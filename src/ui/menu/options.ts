// Origin: WinQuake/menu.c; QuakeSpasm Quake/menu.c
// the Options menu, and the Video menu that stands in for C's

import { cl_alwaysrun } from "../../client/input.ts";
import { lookspring, lookstrafe } from "../../client/cvars.ts";
import { m_pitch, sensitivity } from "../../client/connection.ts";
import { scrModalMessage } from "../screen/modal.ts";
import { scr_viewsize } from "../../client/cvars.ts";
import { bgmvolume, volume } from "../../audio/channels.ts";
import { v_gamma } from "../../client/view/view.ts";
import { cbufAddText } from "../../console/cmd.ts";
import { conToggleConsoleF } from "../../console/console.ts";
import { cvarSetValue, cvarVariableValue } from "../../console/cvar.ts";
import { GL_LINEAR, glTexFilter } from "../../render/shared/texture_filter.ts";
import { hostTiming } from "../../sim/frame_clock.ts";
import {
  K_DOWNARROW,
  K_ENTER,
  K_ESCAPE,
  K_LEFTARROW,
  K_RIGHTARROW,
  K_UPARROW,
  key_menu,
} from "../../platform/key_codes.ts";
import {
  VID_RENDERERS,
  type VidRenderer,
  vidRendererSetting,
  vidSetRendererSetting,
  vidState,
} from "../../platform/vid_state.ts";
import { mMenuAdvancedF } from "./advanced.ts";
import {
  mDrawCheckbox,
  mDrawCursor,
  mDrawPic,
  mDrawSlider,
  mDrawTransPic,
  mPrint,
  mRowAt,
  mSliderTapFraction,
  SLIDER_TAP_LEFT,
} from "./draw.ts";
import { menuGame } from "./game.ts";
import { mMenuKeysF } from "./keys.ts";
import {
  m_none,
  m_options,
  m_video,
  type MenuScreen,
  menuState,
  mOnOff,
  mRow,
  mScreen,
  mSliderRow,
  setKeyDest,
} from "./menu_state.ts";
import { mMenuTouchF } from "./touch.ts";
import { qcServices } from "../../games/shared/qc_services.ts";
import { pageOnItch } from "../../platform/page_settings.ts";

// OPTIONS MENU HELPERS

/** @see WinQuake/menu.c M_AdjustSliders */
function mAdjustSliders(dir: number) {
  qcServices.sLocalSound("misc/menu3.wav");

  switch (mOptionsCursor) {
    case 3: // texture filtering (port addition): flips the gl_texturemode
      // command between Ironwail's two menu modes, "Classic" (nearest texels,
      // linear mipmaps) and "Smooth" (trilinear, the only mode in which
      // Three.js applies gl_texture_anisotropy). GLQuake's default,
      // GL_LINEAR_MIPMAP_NEAREST, stays the default and shows as on.
      cbufAddText(
        glTexFilter.glFilterMax === GL_LINEAR ?
          "gl_texturemode GL_NEAREST_MIPMAP_LINEAR\n" :
          "gl_texturemode GL_LINEAR_MIPMAP_LINEAR\n",
      );
      break;

    case 4: // screen size
      cvarSetValue("viewsize", scr_viewsize.value + dir * 10);
      if (scr_viewsize.value < 30) {
        cvarSetValue("viewsize", 30);
      }
      if (scr_viewsize.value > 120) {
        cvarSetValue("viewsize", 120);
      }
      break;

    case 5: // gamma
      cvarSetValue("gamma", v_gamma.value - dir * 0.05);
      if (v_gamma.value < 0.5) {
        cvarSetValue("gamma", 0.5);
      }
      if (v_gamma.value > 1) {
        cvarSetValue("gamma", 1);
      }
      break;

    case 6: // mouse speed
      cvarSetValue("sensitivity", sensitivity.value + dir * 0.5);
      if (sensitivity.value < 1) {
        cvarSetValue("sensitivity", 1);
      }
      if (sensitivity.value > 11) {
        cvarSetValue("sensitivity", 11);
      }
      break;

    case 7: // music volume
      cvarSetValue("bgmvolume", bgmvolume.value + dir * 0.1);
      if (bgmvolume.value < 0) {
        cvarSetValue("bgmvolume", 0);
      }
      if (bgmvolume.value > 1) {
        cvarSetValue("bgmvolume", 1);
      }
      break;

    case 8: // sfx volume
      cvarSetValue("volume", volume.value + dir * 0.1);
      if (volume.value < 0) {
        cvarSetValue("volume", 0);
      }
      if (volume.value > 1) {
        cvarSetValue("volume", 1);
      }
      break;

    case 9: // always run
      cvarSetValue("cl_alwaysrun", cl_alwaysrun.value !== 0 ? 0 : 1);

      break;

    case 10: // invert mouse
      cvarSetValue("m_pitch", -m_pitch.value);
      break;

    case 11: // lookspring
      cvarSetValue("lookspring", lookspring.value === 0 ? 1 : 0);
      break;

    case 12: // lookstrafe
      cvarSetValue("lookstrafe", lookstrafe.value === 0 ? 1 : 0);
      break;

    case 13: // crosshair
      cvarSetValue("crosshair", cvarVariableValue("crosshair") !== 0 ? 0 : 1);
      break;
  }
}

// OPTIONS MENU

/**
 * An options row: its stable id (web-only, mMenuRows), the text as drawn
 * (mOptionsDraw pads it to line up) and, for a row with a value, how to read
 * it. The rows are in cursor order: up to Crosshair mOptionsKey and
 * mAdjustSliders go by index, below it mOptionsKey goes by id.
 */
interface OptionsRow {
  readonly id: string;
  readonly label: string;
  /** a toggle's state */
  readonly on?: () => boolean;
  /** a slider's position, 0 to 1 (mDrawSlider clamps it) */
  readonly slider?: () => number;
  /**
   * a slider's ends, in its cvar's units (mSliderRow): the value at 0 and
   * at 1
   */
  readonly ends?: readonly [number, number];
}

const optionsRows: readonly OptionsRow[] = [
  { id: "options.controls", label: "    Customize controls" },
  { id: "options.console", label: "         Go to console" },
  { id: "options.reset", label: "     Reset to defaults" },
  {
    id: "options.texture_filtering",
    label: "     Texture Filtering",
    on: () => glTexFilter.glFilterMax === GL_LINEAR,
  },
  {
    id: "options.screen_size",
    label: "           Screen size",
    slider: () => (scr_viewsize.value - 30) / (120 - 30),
    ends: [30, 120],
  },
  {
    id: "options.brightness",
    label: "            Brightness",
    slider: () => (1.0 - v_gamma.value) / 0.5,
    ends: [1, 0.5],
  },
  {
    id: "options.mouse_speed",
    label: "           Mouse Speed",
    slider: () => (sensitivity.value - 1) / 10,
    ends: [1, 11],
  },
  {
    id: "options.music_volume",
    label: "       CD Music Volume",
    slider: () => bgmvolume.value,
    ends: [0, 1],
  },
  {
    id: "options.sound_volume",
    label: "          Sound Volume",
    slider: () => volume.value,
    ends: [0, 1],
  },
  {
    id: "options.always_run",
    label: "            Always Run",
    on: () => cl_alwaysrun.value !== 0,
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
    on: () => cvarVariableValue("crosshair") !== 0,
  },
  { id: "options.touch", label: "        Touch controls" },
  // Web-only: the Advanced pages (mAdvanced*) for cvars that phone and
  // tablet players could otherwise only set from the console
  { id: "options.advanced", label: "              Advanced" },
  // Web-only: the Game data panel (apps/web/src/game_data_panel.ts), where a
  // player adds
  // their own registered or mission-pack paks and moves saves and demos
  { id: "options.game_data", label: "             Game data" },
  // C's "Video Options": here the renderer (see VIDEO MENU)
  { id: "options.video", label: "                 Video" },
  // Port addition: the main menu's Help row is C's Help again, so the
  // credits screen (attribution and source link) is reached from here,
  // which mouse and touch players can use without the console.
  { id: "options.credits", label: "               Credits" },
];
// Web-only: a page packaged for itch.io keeps no player's files, as its games
// share one origin
const itchRows = optionsRows.filter((row) => row.id !== "options.game_data");
let shownRows = optionsRows;
let mOptionsCursor = 0;

/** @see WinQuake/menu.c M_Menu_Options_f */
export function mMenuOptionsF(): void {
  shownRows = pageOnItch() ? itchRows : optionsRows;
  if (mOptionsCursor >= shownRows.length) mOptionsCursor = 0;
  setKeyDest(key_menu);
  menuState.mState = m_options;
  menuState.mEntersound = true;
}

/** @see WinQuake/menu.c M_Options_Draw */
function mOptionsDraw() {
  mDrawTransPic(16, 4, qcServices.drawCachePic(menuGame.pics.plaque));
  const p = qcServices.drawCachePic(menuGame.pics.options);
  mDrawPic((320 - (p !== null ? p.width : 0)) / 2, 4, p);

  for (let i = 0; i < shownRows.length; i++) mOptionsDrawRow(i, 32 + i * 8);

  mDrawCursor(200, 32 + mOptionsCursor * 8);
}

function mOptionsDrawRow(i: number, y: number) {
  const row = shownRows[i];
  mPrint(16, y, row.label);
  if (row.slider !== undefined) mDrawSlider(220, y, row.slider());
  else if (row.on !== undefined) mDrawCheckbox(220, y, row.on());
}

// QuakeSpasm menu.c OPT_DEFAULTS: asks, then resets the archived cvars and
// runs default.cfg, which unbinds all. exec adds the web defaults as at first
// run (host.ts hostExecFilter). C's prompt also gives up after 15 s.
function mOptionsResetDefaults() {
  menuState.mModalTime = hostTiming.realtime;
  scrModalMessage(
    "This will reset all controls\nand stored cvars. Continue? (y/n)\n",
    function (yes) {
      if (yes) {
        cbufAddText("resetcfg\n");
        cbufAddText("exec default.cfg\n");
      }
    },
  );
}

/** @see WinQuake/menu.c M_Options_Key */
function mOptionsKey(key: number) {
  switch (key) {
    case K_ESCAPE:
      menuGame.mMenuMainF();
      break;
    case K_ENTER:
      menuState.mEntersound = true;
      switch (shownRows[mOptionsCursor].id) {
        case "options.controls":
          mMenuKeysF();
          break;
        case "options.console":
          menuState.mState = m_none;
          conToggleConsoleF();
          break;
        case "options.touch":
          mMenuTouchF();
          break;
        case "options.advanced":
          mMenuAdvancedF();
          break;
        case "options.game_data":
          cbufAddText("menu_gamedata\n");
          break;
        case "options.video":
          mMenuVideoF();
          break;
        case "options.credits":
          menuGame.mMenuCreditsF();
          break;
        case "options.reset":
          mOptionsResetDefaults();
          break;
        default:
          mAdjustSliders(1);
          break;
      }

      break;
    case K_UPARROW:
      qcServices.sLocalSound("misc/menu1.wav");
      mOptionsCursor--;
      if (mOptionsCursor < 0) {
        mOptionsCursor = shownRows.length - 1;
      }
      break;
    case K_DOWNARROW:
      qcServices.sLocalSound("misc/menu1.wav");
      mOptionsCursor++;
      if (mOptionsCursor >= shownRows.length) {
        mOptionsCursor = 0;
      }
      break;
    case K_LEFTARROW:
      mAdjustSliders(-1);
      break;
    case K_RIGHTARROW:
      mAdjustSliders(1);
      break;
  }
}

// Set an Options slider (rows 4 to 8) from a fraction of its range
function mOptionsSetSlider(item: number, r: number) {
  qcServices.sLocalSound("misc/menu3.wav");

  switch (item) {
    case 4: // screen size, 30 to 120 in steps of 10
      cvarSetValue("viewsize", 30 + Math.round(r * 9) * 10);
      break;
    case 5: // gamma, 1 (dark) to 0.5 (bright)
      cvarSetValue("gamma", Math.round((1 - r * 0.5) * 20) / 20);
      break;
    case 6: // mouse speed, 1 to 11 in steps of 0.5
      cvarSetValue("sensitivity", 1 + Math.round(r * 20) / 2);
      break;
    case 7: // music volume
      cvarSetValue("bgmvolume", Math.round(r * 10) / 10);
      break;
    case 8: // sound volume
      cvarSetValue("volume", Math.round(r * 10) / 10);
      break;
  }
}

function mOptionsRow(row: OptionsRow) {
  if (row.slider !== undefined && row.ends !== undefined) {
    return mSliderRow(
      row.id,
      row.label,
      row.slider(),
      row.ends[0],
      row.ends[1],
    );
  }
  if (row.on !== undefined) {
    return mRow(row.id, row.label, "toggle", mOnOff(row.on()));
  }
  return mRow(row.id, row.label);
}

export const optionsScreen: MenuScreen = mScreen({
  draw: mOptionsDraw,
  key: mOptionsKey,
  big: {
    pic: () => menuGame.pics.options,
    count: () => shownRows.length,
    drawRow: mOptionsDrawRow,
    cursorX: 200,
  },
  rowAt: (vy) => mRowAt(vy, 32, 8, shownRows.length),
  hover: (row) => {
    mOptionsCursor = row;
  },
  click: (row, vx) => {
    mOptionsCursor = row;

    // Tapping on a slider sets it there (Enter only ever raises it)
    if (row >= 4 && row <= 8 && vx >= SLIDER_TAP_LEFT) {
      mOptionsSetSlider(row, mSliderTapFraction(vx));
      return;
    }

    mOptionsKey(K_ENTER);
  },
  cursor: () => mOptionsCursor,
  rows: () => shownRows.map(mOptionsRow),
});

// VIDEO MENU
//
// C lists video modes here. A canvas fills its window, so the one choice is
// what draws it (web-only, vid_state.ts vidRendererSetting): WebGPU takes
// WebGPU where there is one, and so does automatic except where there is
// immersive VR (platform/browser/video.ts vidChooseWebGL). A lost WebGPU device
// sets WebGL2 by itself (platform/browser/context_loss.ts), and this undoes it.

const VIDEO_RENDERER_NAMES: Record<VidRenderer, string> = {
  auto: "automatic",
  webgpu: "WebGPU",
  webgl: "WebGL2",
};

/** @see WinQuake/menu.c M_Menu_Video_f */
export function mMenuVideoF(): void {
  setKeyDest(key_menu);
  menuState.mState = m_video;
  menuState.mEntersound = true;
}

function mVideoNow(): string {
  return vidState.renderer?.backend?.isWebGPUBackend === true ?
    "WebGPU" :
    "WebGL2";
}

function mVideoStep(dir: number): void {
  qcServices.sLocalSound("misc/menu3.wav");
  const n = VID_RENDERERS.length;
  const i = VID_RENDERERS.indexOf(vidRendererSetting());
  vidSetRendererSetting(VID_RENDERERS[(i + dir + n) % n]);
}

function mVideoDrawRow(_row: number, y: number) {
  mPrint(16, y, "              Renderer");
  mPrint(220, y, VIDEO_RENDERER_NAMES[vidRendererSetting()]);
}

function mVideoDrawNotes(y: number) {
  mPrint(16, y, `Now drawing with ${mVideoNow()}.`);
  mPrint(16, y + 8, "A change applies after a reload.");
}

/** @see WinQuake/menu.c M_Video_Draw */
function mVideoDraw() {
  mVideoDrawRow(0, 32);
  mDrawCursor(200, 32);
  mVideoDrawNotes(56);
}

/** @see WinQuake/menu.c M_Video_Key */
function mVideoKey(key: number) {
  switch (key) {
    case K_ESCAPE:
      mMenuOptionsF();
      break;
    case K_LEFTARROW:
      mVideoStep(-1);
      break;
    case K_RIGHTARROW:
    case K_ENTER:
      mVideoStep(1);
      break;
  }
}

export const videoScreen: MenuScreen = mScreen({
  draw: mVideoDraw,
  key: mVideoKey,
  big: {
    title: () => "Video",
    count: () => 1,
    drawRow: mVideoDrawRow,
    cursorX: 200,
    drawFooter: mVideoDrawNotes,
    footerHeight: 16,
  },
  rowAt: (vy) => mRowAt(vy, 32, 8, 1),
  click: () => mVideoStep(1),
  cursor: () => 0,
  rows: () => [
    mRow(
      "video.renderer",
      "Renderer",
      "choice",
      VIDEO_RENDERER_NAMES[vidRendererSetting()],
    ),
  ],
});

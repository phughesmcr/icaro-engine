// Origin: WinQuake/gl_draw.c
// Draw_Init: gl_texturemode, the 2D console commands and the art they load
// In the port: the HUD, menu and console record into the 2D command list
// (draw2d.ts), which the renderer draws in one pass (draw2d_pass.ts)

import type { GLPic } from "../platform/ports/render_port.ts";
import { conPrintf } from "../console/console.ts";
import { cmdAddCommand, cmdArgc, cmdArgv } from "../console/cmd.ts";
import {
  GL_LINEAR,
  GL_LINEAR_MIPMAP_LINEAR,
  GL_LINEAR_MIPMAP_NEAREST,
  GL_NEAREST,
  GL_NEAREST_MIPMAP_LINEAR,
  GL_NEAREST_MIPMAP_NEAREST,
  glTexFilter,
} from "../render/frontend/texture_filter.ts";
import {
  _calculateUIScale,
  _textureModeChanged,
  _uiScale,
  scrConHeightF,
  scrUIScaleDownF,
  scrUIScaleUpF,
} from "./canvas.ts";
import { _loadConback, drawPicFromWad } from "./pics.ts";
import { _loadCharset } from "./text.ts";

/** @see WinQuake/gl_draw.c draw_disc */
export let drawDisc: GLPic | null = null;

/** @see WinQuake/gl_draw.c draw_backtile */
export let drawBacktile: GLPic | null = null;

// gl_draw.c glmode_t modes[]
const modes = [
  { name: "GL_NEAREST", minimize: GL_NEAREST, maximize: GL_NEAREST },
  { name: "GL_LINEAR", minimize: GL_LINEAR, maximize: GL_LINEAR },
  {
    name: "GL_NEAREST_MIPMAP_NEAREST",
    minimize: GL_NEAREST_MIPMAP_NEAREST,
    maximize: GL_NEAREST,
  },
  {
    name: "GL_LINEAR_MIPMAP_NEAREST",
    minimize: GL_LINEAR_MIPMAP_NEAREST,
    maximize: GL_LINEAR,
  },
  {
    name: "GL_NEAREST_MIPMAP_LINEAR",
    minimize: GL_NEAREST_MIPMAP_LINEAR,
    maximize: GL_NEAREST,
  },
  {
    name: "GL_LINEAR_MIPMAP_LINEAR",
    minimize: GL_LINEAR_MIPMAP_LINEAR,
    maximize: GL_LINEAR,
  },
];

/** @see WinQuake/gl_draw.c Draw_TextureMode_f */
export function drawTextureModeF(): void {
  let i;

  if (cmdArgc() === 1) {
    for (i = 0; i < 6; i++) {
      if (glTexFilter.glFilterMin === modes[i].minimize) {
        conPrintf("%s\n", modes[i].name);
        return;
      }
    }

    conPrintf("current filter is unknown???\n");
    return;
  }

  const arg = cmdArgv(1).toLowerCase(); // Q_strcasecmp
  for (i = 0; i < 6; i++) {
    if (modes[i].name.toLowerCase() === arg) {
      break;
    }
  }

  if (i === 6) {
    conPrintf("bad filter name\n");
    return;
  }

  glTexFilter.glFilterMin = modes[i].minimize;
  glTexFilter.glFilterMax = modes[i].maximize;

  // change all the existing mipmap texture objects (Renderer
  // .textureModeChanged, set by the client through drawSetExternals)
  if (_textureModeChanged !== null) _textureModeChanged();
}

/**
 * Register the 2D drawing console commands. gl_draw.c Draw_Init adds
 * gl_texturemode; the UI scale commands are the port's own.
 * Called from drawInit.
 */
function drawInitCommands() {
  cmdAddCommand("gl_texturemode", drawTextureModeF);
  cmdAddCommand("scr_conheight", scrConHeightF);
  cmdAddCommand("uiscale+", scrUIScaleUpF);
  cmdAddCommand("uiscale-", scrUIScaleDownF);
}

/** @see WinQuake/gl_draw.c Draw_Init */
export function drawInit(): void {
  // Initial scale calculation
  _calculateUIScale();

  // Register console commands
  drawInitCommands();

  // Load charset from WAD for character drawing
  _loadCharset();

  // Load conback from PAK (gfx/conback.lmp)
  _loadConback();

  // Load disc and backtile from WAD
  drawDisc = drawPicFromWad("disc");
  drawBacktile = drawPicFromWad("backtile");

  conPrintf(
    "GL_Draw initialized (2D command list, scale=" + _uiScale + "x)\n",
  );
}

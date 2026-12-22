/// <reference lib="dom" />
// Origin: WinQuake/gl_screen.c; WinQuake/gl_vidnt.c; QuakeSpasm Quake/gl_screen.c; Ironwail Quake/gl_screen.c; Quakespasm-Spiked Quake/gl_screen.c
// GL screen management
// Master for refresh, status bar, console, chat, notify, etc
//
// The engine's half of gl_screen.c: scrInit, the loading plaque, the
// screenshot and scrUpdateScreen, which draws the refdef, console, centre
// print and modal prompts from the files beside it. The game draws the HUD,
// intermission and menus through its GameClient (Quake: client.ts, with the
// HUD's half of gl_screen.c in status_hud.ts).

import { SERVER_OK } from "../../platform/trust.ts";
import { touchArea } from "../../platform/ports/touch_port.ts";
import {
  conClearNotify,
  conPrintf,
  conSetExternals,
} from "../../console/console.ts";
import { comErrorMessage } from "../../fs/pak_format.ts";
import {
  drawBeginFrame,
  drawGetCanvasScale,
  drawGetVirtualHeight,
  drawGetVirtualWidth,
  drawSetCanvasScale,
} from "../canvas.ts";
import {
  drawCachePic,
  drawPic,
  drawPicFromWad,
  glSet2D,
  scr_conalpha,
} from "../pics.ts";
import { drawFadeScreen, drawTileClear } from "../primitives.ts";
import type { GLPic } from "../../platform/ports/draw2d_port.ts";
import { cvarRegisterVariable } from "../../console/cvar.ts";
import { cmdAddCommand } from "../../console/cmd.ts";
import { keySetExternals } from "../../console/keys/keys.ts";
import {
  glContextLossInit,
  glContextLost,
  isXRActive,
  vidClearScreen,
  vidState,
} from "../../platform/vid_state.ts";
import { rRefdef as _rRefdef } from "../../render/frontend/refdef.ts";
import {
  cl_gun_fovscale,
  cl_gun_x,
  cl_gun_y,
  cl_gun_z,
  r_waterwarp,
} from "../../render/shared/cvars.ts";
import { sStopAllSounds } from "../../audio/output.ts";
import { cl, cls } from "../../client/session.ts";
import {
  v_contrast,
  v_gamma,
  vRenderView,
  vUpdatePalette,
} from "../../client/view/view.ts";
import { d2dSetBrightness } from "../draw2d.ts";
import { gameClientState } from "../../host/game_client.ts";
import { clFrame } from "../../client/frame.ts";
import { clState } from "../../client/client_state.ts";
import { scrState } from "../screen_state.ts";
import { scr_viewsize } from "../../client/cvars.ts";
import { hostTiming } from "../../sim/frame_clock.ts";
import { conState } from "../../console/console_state.ts";
import { keyState } from "../../console/keys/key_state.ts";
import { key_game } from "../../platform/key_codes.ts";
import { SIGNONS } from "../../host/client_port.ts";
import {
  scrCheckDrawCenterString,
  scrSetCentertimeOff,
} from "./center_print.ts";
import { scrDrawConsole, scrSetUpToDrawConsole } from "./console_height.ts";
import { scrDrawCrosshair } from "./crosshair.ts";
import {
  con_logcenterprint,
  gl_triplebuffer,
  scr_centertime,
  scr_clock,
  scr_conscale,
  scr_conspeed,
  scr_crosshairscale,
  scr_fov,
  scr_printspeed,
  scr_showfps,
  scr_showpause,
  scr_showram,
  scr_showturtle,
  scr_usekfont,
  scr_zoomfov,
  scr_zoomspeed,
} from "./cvars.ts";
import { scrDrawdialog, scrDrawNotifyString } from "./modal.ts";
import {
  r_netgraph,
  scrDrawClock,
  scrDrawFPS,
  scrDrawGPU,
  scrDrawNetGraph,
  scrDrawPause,
} from "./overlays.ts";
import {
  _vid,
  sbLines,
  scrBaseFov,
  scrCalcRefdef,
  scrSizeDownF,
  scrSizeUpF,
  scrToggleZoomF,
  scrVrect,
  scrZoomDownF,
  scrZoomUpF,
} from "./view_size.ts";

// GL SCREEN STATE

let oldfov = 0;
let oldbasefov = 0;
let oldtouch = false;
let oldscreensize = 0;
let oldconscale = 0; // console canvas scale scrConCurrent was last measured in

/** @see WinQuake/gl_screen.c scr_net */
let scrNet: GLPic | null = null;
/** @see WinQuake/gl_screen.c scr_turtle */
let scrTurtle: GLPic | null = null;

/** @see WinQuake/gl_screen.c scr_disabled_time */
let scrDisabledTime = 0;

/** @see WinQuake/gl_screen.c block_drawing */
const blockDrawing = false;

/** @see WinQuake/gl_screen.c SCR_Init */
export function scrInit(): void {
  keySetExternals({
    scr_conscale,
    drawSetCanvasScale,
  });
  conSetExternals({ drawGetVirtualWidth, drawGetVirtualHeight });

  glContextLossInit(vidState.renderer); // web-only: context loss and restore

  cvarRegisterVariable(scr_fov);
  cvarRegisterVariable(scr_zoomfov);
  cvarRegisterVariable(scr_zoomspeed);
  cvarRegisterVariable(scr_viewsize);
  cvarRegisterVariable(scr_conspeed);
  cvarRegisterVariable(scr_showram);
  cvarRegisterVariable(scr_showturtle);
  cvarRegisterVariable(con_logcenterprint); //johnfitz
  cvarRegisterVariable(scr_showpause);
  cvarRegisterVariable(scr_centertime);
  cvarRegisterVariable(scr_printspeed);
  cvarRegisterVariable(gl_triplebuffer);
  cvarRegisterVariable(scr_showfps);
  cvarRegisterVariable(scr_clock);
  cvarRegisterVariable(r_netgraph);
  // The game's HUD cvars (Quake: scr_sbaralpha, scr_sbarscale, hudstyle)
  const client = gameClientState.client;
  if (client !== null) client.initScreen();
  cvarRegisterVariable(scr_conscale);
  cvarRegisterVariable(scr_crosshairscale);
  cvarRegisterVariable(scr_conalpha); // Ironwail registers it in Draw_Init
  cvarRegisterVariable(scr_usekfont); // 2021 re-release
  cvarRegisterVariable(r_waterwarp);
  cvarRegisterVariable(cl_gun_fovscale); // Ironwail: SCR_Init
  cvarRegisterVariable(cl_gun_x);
  cvarRegisterVariable(cl_gun_y);
  cvarRegisterVariable(cl_gun_z);

  // register our commands
  cmdAddCommand("screenshot", scrScreenShotF);
  // SERVER_OK: progs_dump cutscene.qc
  cmdAddCommand("sizeup", scrSizeUpF, SERVER_OK);
  cmdAddCommand("sizedown", scrSizeDownF, SERVER_OK);
  // Ironwail. Not SERVER_OK: a remote server's stufftext can't zoom the view
  cmdAddCommand("togglezoom", scrToggleZoomF);
  cmdAddCommand("+zoom", scrZoomDownF);
  cmdAddCommand("-zoom", scrZoomUpF);

  scrNet = drawPicFromWad("net");
  scrTurtle = drawPicFromWad("turtle");

  scrState.scrInitialized = true;
}

/** @see WinQuake/gl_screen.c SCR_DrawRam */
function scrDrawRam() {
  if (scr_showram.value === 0) {
    return;
  }

  // rCacheThrash is not applicable in Three.js port
}

// scrDrawTurtle
let turtleCount = 0;

/** @see WinQuake/gl_screen.c SCR_DrawTurtle */
function scrDrawTurtle() {
  if (scr_showturtle.value === 0) {
    return;
  }

  if (hostTiming.hostFrametime < 0.1) {
    turtleCount = 0;
    return;
  }

  turtleCount++;
  if (turtleCount < 3) {
    return;
  }

  drawPic(scrVrect.x, scrVrect.y, scrTurtle);
}

/** @see WinQuake/gl_screen.c SCR_DrawNet */
function scrDrawNet() {
  if (hostTiming.realtime - cl.lastReceivedMessage < 0.3) {
    return;
  }
  if (cls.demoplayback) {
    return;
  }

  drawPic(scrVrect.x + 64, scrVrect.y, scrNet);
}

/** @see WinQuake/gl_screen.c SCR_DrawLoading */
function scrDrawLoading(): void {
  if (!scrState.scrDrawloading) {
    return;
  }

  const pic = drawCachePic("gfx/loading.lmp");
  if (pic !== null) {
    drawPic(
      (_vid.width - (pic.width || 0)) / 2,
      (_vid.height - 48 - (pic.height || 0)) / 2,
      pic,
    );
  }
}

/** @see WinQuake/gl_screen.c SCR_TileClear */
function scrTileClear() {
  if (_rRefdef.vrect.x > 0) {
    // left
    drawTileClear(0, 0, _rRefdef.vrect.x, _vid.height - sbLines);
    // right
    drawTileClear(
      _rRefdef.vrect.x + _rRefdef.vrect.width,
      0,
      _vid.width - _rRefdef.vrect.x + _rRefdef.vrect.width,
      _vid.height - sbLines,
    );
  }

  if (_rRefdef.vrect.y > 0) {
    // top
    drawTileClear(
      _rRefdef.vrect.x,
      0,
      _rRefdef.vrect.x + _rRefdef.vrect.width,
      _rRefdef.vrect.y,
    );
    // bottom
    drawTileClear(
      _rRefdef.vrect.x,
      _rRefdef.vrect.y + _rRefdef.vrect.height,
      _rRefdef.vrect.width,
      _vid.height - sbLines -
        (_rRefdef.vrect.height + _rRefdef.vrect.y),
    );
  }
}

// scrScreenShotF
let _screenshotPending = false;

/** @see WinQuake/gl_screen.c SCR_ScreenShot_f */
function scrScreenShotF() {
  _screenshotPending = true;
  conPrintf("Capturing screenshot...\n");
}

function scrDoScreenShot() {
  if (vidState.renderer == null) {
    conPrintf("Screenshot: renderer not initialized\n");
    return;
  }

  const canvas = vidState.renderer.domElement;

  try {
    // toDataURL is synchronous — reads the buffer before it's cleared
    // unchecked as before: a renderer without a canvas lands in the catch
    const dataURL = canvas!.toDataURL!("image/png");

    const link = document.createElement("a");
    link.download = "quake_screenshot.png";
    link.href = dataURL;
    link.click();

    conPrintf("Screenshot saved\n");
  } catch (e) {
    conPrintf("Screenshot failed: " + comErrorMessage(e) + "\n");
  }
}

/** @see WinQuake/gl_screen.c SCR_BeginLoadingPlaque */
export function scrBeginLoadingPlaque(): void {
  sStopAllSounds();

  if (cls.state !== 2) { // ca_connected
    return;
  }
  if (cls.signon !== SIGNONS) {
    return;
  }

  // redraw with no console and the loading plaque
  conClearNotify();
  scrSetCentertimeOff(0);
  scrState.scrConCurrent = 0;

  scrState.scrDrawloading = true;
  const client = gameClientState.client;
  if (client !== null) client.hudChanged();
  scrUpdateScreen();
  scrState.scrDrawloading = false;

  scrState.scrDisabledForLoading = true;
  scrDisabledTime = hostTiming.realtime;
}

/** @see WinQuake/gl_screen.c SCR_EndLoadingPlaque */
export function scrEndLoadingPlaque(): void {
  scrState.scrDisabledForLoading = false;
  conClearNotify();
}

/**
 * This is called every frame, and can also be called explicitly to flush
 * text to the screen.
 *
 * WARNING: be very careful calling this from elsewhere, because the refresh
 * needs almost the entire 256k of stack space!
 * @see WinQuake/gl_screen.c SCR_UpdateScreen
 */
export function scrUpdateScreen(): void {
  // scrSkipdraw is web-only: an agent step that draws nothing
  if (blockDrawing || scrState.scrSkipdraw === true) {
    return;
  }

  _vid.numpages = 2 + gl_triplebuffer.value;

  if (scrState.scrDisabledForLoading) {
    if (hostTiming.realtime - scrDisabledTime > 60) {
      scrState.scrDisabledForLoading = false;
      conPrintf("load failed.\n");
    } else {
      return;
    }
  }

  if (!scrState.scrInitialized || !conState.conInitialized) {
    return; // not initialized yet
  }

  // Web-only: no drawing while the WebGL context is lost (context_loss.ts)
  if (glContextLost()) {
    return;
  }

  // GL_BeginRendering (gl_vidnt.c): clear the colour buffer so no earlier
  // frame shows through, with the first render into it. WebXR draws the view
  // straight into its framebuffer, so clears it here.
  vidState.screenClear = vidState.renderer !== null;
  if (isXRActive()) vidClearScreen();

  // Clear 2D overlay
  drawBeginFrame();
  d2dSetBrightness(v_gamma.value, v_contrast.value);

  // determine size of refresh window
  if (oldfov !== scr_fov.value) {
    oldfov = scr_fov.value;
    _vid.recalcRefdef = true;
  }

  // zoom_fov changed, or clClearState dropped a zoom
  const basefov = scrBaseFov();
  if (oldbasefov !== basefov) {
    oldbasefov = basefov;
    _vid.recalcRefdef = true;
  }

  // a finger or a mouse taking over widens the view or not (scrViewWiden)
  if (oldtouch !== touchArea.active) {
    oldtouch = touchArea.active;
    _vid.recalcRefdef = true;
  }

  if (oldscreensize !== scr_viewsize.value) {
    oldscreensize = scr_viewsize.value;
    _vid.recalcRefdef = true;
  }

  // The game's HUD settings that size the view (Quake: scr_sbaralpha,
  // scr_sbarscale, hudstyle)
  const client = gameClientState.client;
  if (client !== null && client.hudLayoutChanged()) {
    _vid.recalcRefdef = true;
  }

  if (_vid.recalcRefdef) {
    scrCalcRefdef();
  }

  // do 3D refresh drawing, and then update the screen
  //
  // The console is laid out on its own canvas (scr_conscale). scrConCurrent
  // is kept in its units, so rescale it when that scale changes.
  const conscale = drawGetCanvasScale(scr_conscale.value);
  if (oldconscale > 0 && conscale !== oldconscale) {
    scrState.scrConCurrent = scrState.scrConCurrent * oldconscale /
      conscale;
  }
  oldconscale = conscale;

  drawSetCanvasScale(scr_conscale.value);
  try {
    scrSetUpToDrawConsole();
  } finally {
    drawSetCanvasScale(0);
  }

  // With no renderer (the headless host, decision 4) the view is not
  // computed at all: vCalcRefdef writes client state (cl.viewent, the pitch
  // drift) that would change what agents send.
  let csqcDrewView = false;
  if (clState.clRenderer !== null) {
    // A client program with CSQC_UpdateView draws the view and its HUD itself
    // (Quakespasm-Spiked SCR_UpdateScreen); endFrame follows either way
    csqcDrewView = clState.csqcUpdateView !== null && clState.csqcUpdateView();
    if (csqcDrewView === false) vRenderView();

    // R_WarpScaleView (Ironwail r_waterwarp 1), then R_GammaCorrect
    // (QuakeSpasm GLSLGamma_GammaCorrect) on the finished view
    clState.clRenderer.endFrame(clFrame);
  }

  glSet2D();

  // draw any areas not covered by the refresh
  if (csqcDrewView === false) scrTileClear();

  if (scrDrawdialog) {
    if (client !== null && csqcDrewView === false) client.drawHud();
    drawFadeScreen();
    scrDrawNotifyString();
  } else if (scrState.scrDrawloading) {
    scrDrawLoading();
    if (client !== null && csqcDrewView === false) client.drawHud();
  } else if (cl.intermission === 1 && keyState.keyDest === key_game) {
    if (client !== null) client.drawIntermission();
  } else if (cl.intermission === 2 && keyState.keyDest === key_game) {
    if (client !== null) client.drawFinale();
    scrCheckDrawCenterString();
  } else {
    // the program draws its own, or asks the engine for them (VF_DRAWENGINESBAR,
    // VF_DRAWCROSSHAIR)
    if (csqcDrewView === false) scrDrawCrosshair();

    scrDrawRam();
    scrDrawNet();
    scrDrawTurtle();
    scrDrawPause();
    scrCheckDrawCenterString();
    if (client !== null && csqcDrewView === false) client.drawHud();
    scrDrawNetGraph();
    scrDrawFPS(); //johnfitz
    scrDrawGPU();
    scrDrawClock(); //johnfitz
    drawSetCanvasScale(scr_conscale.value);
    try {
      scrDrawConsole();
    } finally {
      drawSetCanvasScale(0);
    }
    if (client !== null) client.drawMenu();
  }

  vUpdatePalette();

  // The 2D drawing above is a command list: draw it over the finished view
  if (clState.clRenderer !== null) clState.clRenderer.draw2D();
  vidClearScreen(); // a frame with nothing on the canvas

  // GL_EndRendering: three.js presents at the end of the frame

  // Capture screenshot after render, while draw buffer is still valid
  if (_screenshotPending) {
    _screenshotPending = false;
    scrDoScreenShot();
  }
}

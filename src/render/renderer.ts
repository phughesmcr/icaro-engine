// Origin: Icaro
// The three.js implementation of the Renderer port
// (docs/design/engine-interfaces.md 2.1 to 2.5): one object over the existing
// renderer modules, which the client reaches only through the port. Only
// apps/web/src/render_browser.ts imports this module.

import { rBindScene, rBound, rSetDebugServer } from "./bound.ts";
import { rBeginView, rCheckQuality, rRenderView } from "./scene_passes.ts";
import { dFlushCaches, rInit, rNewMap } from "./startup.ts";
import { playerSkinsTranslate } from "./frontend/player_skin.ts";
import { rPushDlights } from "./frontend/dynamic_light.ts";
import { rWarmupCancel, rWarmupStart, rWarmupWhenReady } from "./warmup.ts";
import { skyLoadSkyBox } from "./sky.ts";
import { rOrigin, vpn, vright, vup } from "./frontend/refdef.ts";
import { glUpdateTextureFiltering } from "./definitions.ts";
import { glModelUploader } from "./model_upload.ts";
import { rWarpScreen } from "./screen_warp.ts";
import { rGammaCorrect } from "./gamma.ts";
import { rDraw2D, rDraw2DFlush, rTargetNextFrame } from "./draw2d_pass.ts";
import { vidDynResFrame } from "./dynamic_resolution.ts";
import { dynresHeld } from "../util/dynres.ts";
import { partCapFrame } from "../fx/particle_cap.ts";
import { isXRActive, vid_vsync } from "../platform/vid_state.ts";
import { rState } from "./render_state.ts";
import { rReadViewBuffers } from "./view_buffers.ts";
import { threeTables } from "./scene_tables.ts";
import {
  viewRecordFill,
  viewRecordFog,
  viewRecordSignon,
} from "./frontend/view_record.ts";
import {
  gputime,
  rGPUTimeBeginFrame,
  rGPUTimeEndFrame,
  rGPUTimeInit,
} from "./gpu_time.ts";
import type {
  Renderer,
  RenderFeedback,
  RenderSession,
} from "../platform/ports/render_port.ts";

const session: RenderSession = {
  newMap: rNewMap,
  clearMemory: dFlushCaches,
  warmup(frame) {
    // the first frame's fog, as the record will have it
    viewRecordFog(threeTables.view, frame.fog);
    rWarmupStart(rBound.rWorld, threeTables.view);
  },
  whenWarm: rWarmupWhenReady,
  cancelWarmup: rWarmupCancel,
  translatePlayerSkin: (playernum, colors) =>
    playerSkinsTranslate(
      playernum,
      colors,
      rBound.rWorld !== null ? rBound.rWorld.entities : null,
    ),
  loadSkyBox: skyLoadSkyBox,
  setDebugServer: rSetDebugServer,
};

const feedback: RenderFeedback = {
  rOrigin,
  vpn,
  vright,
  vup,
  get rFrameCount() {
    return rState.rFrameCount;
  },
  get gpuStatus() {
    return gputime.status;
  },
  get gpuSamples() {
    return gputime.samples;
  },
  get gpuTotalMs() {
    return gputime.total_ms;
  },
};

/**
 * Ironwail r_waterwarp 1 (R_WarpScaleView): warp the 3D view while underwater
 * (or while the server forces it), then QuakeSpasm GLSLGamma_GammaCorrect:
 * gamma and contrast on the finished view. Nothing when the view has been
 * presented. Reads the view record, which renderView fills before it presents
 * the view before: the view's clock, as the client's frame had it.
 */
function finishView(): void {
  const view = threeTables.view;
  rWarpScreen(view.time, view.forceunderwater);
  rGammaCorrect();
}

const renderer: Renderer = {
  bind: rBindScene,
  init() {
    // gl_rmisc.c R_Init: registers the model uploader (GL_ModelUpload_Init),
    // the renderer cvars and commands, and builds the scene and camera.
    rInit();
    rGPUTimeInit(); // Icaro: r_gputime
  },
  models: glModelUploader,
  session,
  feedback,
  beginView: rBeginView,
  beginFrame(maxfps, timedemo, now) {
    rGPUTimeBeginFrame();
    rCheckQuality();
    const hold = dynresHeld(timedemo, isXRActive(), vid_vsync.value);
    vidDynResFrame(maxfps, hold, now);
    partCapFrame(maxfps, hold, now);
  },
  renderView(frame) {
    // A CSQC view into a render target leaves the screen alone: the view
    // before it is presented (it can't wait in the view target the target's
    // view reuses), and the 2D waits for the next view on the screen. WebXR
    // draws no targets.
    if (frame.viewtarget !== null) {
      if (isXRActive()) return;
      viewRecordFill(threeTables.view, frame);
      finishView();
      rPushDlights(frame, rBound.rWorld, rState.rFrameCount);
      rRenderView(false);
      return;
    }
    // A CSQC program's later views (`renderscene` again): the one before is
    // finished first, so each is warped and corrected in its own rectangle,
    // and the 2D drawn since goes under this one. WebXR has one view.
    const later = frame.viewsdrawn > 0;
    if (later && isXRActive()) return;
    viewRecordFill(threeTables.view, frame);
    if (later) finishView();
    const under = rDraw2DFlush();
    rPushDlights(frame, rBound.rWorld, rState.rFrameCount);
    rRenderView(later || under);
  },
  endFrame(frame) {
    // endFrame runs on frames with no view too: software emulation's lookup
    // table reads signon
    viewRecordSignon(threeTables.view, frame);
    rTargetNextFrame();
    finishView();
    rGPUTimeEndFrame();
  },
  draw2D: rDraw2D,
  readViewBuffers: rReadViewBuffers,
  textureModeChanged: glUpdateTextureFiltering,
  shutdown() {
    // vidShutdown (platform) releases the WebGPU/WebGL device; the scene
    // graph has nothing of its own to free.
  },
};

/**
 * The three.js renderer: the port, plus the camera and scene apps/web/src/main.ts hands
 * to WebXR (2.3: no three.js type appears in the port). Both are null until
 * renderer.init has run.
 */
export function createThreeRenderer() {
  return {
    renderer,
    get camera() {
      return rState.camera;
    },
    get scene() {
      return rState.scene;
    },
  };
}

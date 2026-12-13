// Origin: Icaro
// The three.js implementation of the Renderer port
// (docs/design/engine-interfaces.md 2.1 to 2.5): one object over the existing
// renderer modules, which the client reaches only through the port. Only
// apps/web/src/render_browser.ts imports this module.

import {
  rBindScene,
  rBound,
  rSetDebugServer,
} from "../platform/ports/scene_bind.ts";
import { rBeginView, rCheckQuality, rRenderView } from "./gl_rmain.ts";
import { dFlushCaches, rInit, rNewMap } from "./startup.ts";
import { rTranslatePlayerSkin } from "./player_skin.ts";
import { rPushDlights } from "./dynamic_light.ts";
import { rWarmupCancel, rWarmupStart, rWarmupWhenReady } from "./warmup.ts";
import { skyLoadSkyBox } from "./sky.ts";
import {
  rBlobExplosion,
  rClearParticles,
  rEntityParticles,
  rLavaSplash,
  rParticleExplosion,
  rParticleExplosion2,
  rRocketTrail,
  rRunParticleEffect,
  rTeleportSplash,
} from "./particles/points.ts";
import { rOrigin, vpn, vright, vup } from "./frontend/refresh.ts";
import { glUpdateTextureFiltering } from "./definitions.ts";
import { glModelUploader } from "./model_upload.ts";
import { rWarpScreen } from "./screen_warp.ts";
import { rGammaCorrect } from "./gamma.ts";
import { rDraw2D, rDraw2DFlush, rTargetNextFrame } from "./draw2d_pass.ts";
import { dynresHeld, vidDynResFrame } from "./dynamic_resolution.ts";
import { partCapFrame } from "./particles/cap.ts";
import { isXRActive, vid_vsync } from "../platform/vid_state.ts";
import { rState } from "./render_state.ts";
import { rReadViewBuffers } from "./view_buffers.ts";
import {
  gputime,
  rGPUTimeBeginFrame,
  rGPUTimeEndFrame,
  rGPUTimeInit,
} from "./gpu_time.ts";
import type {
  ParticleSink,
  Renderer,
  RenderFeedback,
  RenderFrame,
  RenderSession,
} from "../platform/ports/render_port.ts";
import { rParticleWeather } from "./particles/script_draw.ts";

const session: RenderSession = {
  newMap: rNewMap,
  clearMemory: dFlushCaches,
  warmup: (frame) => rWarmupStart(rBound.rWorld, frame.fog),
  whenWarm: rWarmupWhenReady,
  cancelWarmup: rWarmupCancel,
  translatePlayerSkin: rTranslatePlayerSkin,
  loadSkyBox: skyLoadSkyBox,
  setDebugServer: rSetDebugServer,
};

const particles: ParticleSink = {
  runParticleEffect: rRunParticleEffect,
  rocketTrail: rRocketTrail,
  entityParticles: rEntityParticles,
  particleExplosion: rParticleExplosion,
  particleExplosion2: rParticleExplosion2,
  blobExplosion: rBlobExplosion,
  lavaSplash: rLavaSplash,
  teleportSplash: rTeleportSplash,
  particleWeather: rParticleWeather,
  clear: rClearParticles,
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
 * presented.
 */
function finishView(frame: RenderFrame): void {
  rWarpScreen(frame.time, frame.forceunderwater);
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
  particles,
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
      finishView(frame);
      rPushDlights(frame, rBound.rWorld);
      rRenderView(false);
      return;
    }
    // A CSQC program's later views (`renderscene` again): the one before is
    // finished first, so each is warped and corrected in its own rectangle,
    // and the 2D drawn since goes under this one. WebXR has one view.
    const later = frame.viewsdrawn > 0;
    if (later) {
      if (isXRActive()) return;
      finishView(frame);
    }
    const under = rDraw2DFlush();
    rPushDlights(frame, rBound.rWorld);
    rRenderView(later || under);
  },
  endFrame(frame) {
    rTargetNextFrame();
    finishView(frame);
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

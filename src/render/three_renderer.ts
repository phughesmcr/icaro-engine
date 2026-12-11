// Origin: Icaro
// The three.js implementation of the Renderer port
// (docs/design/engine-interfaces.md 2.1 to 2.5): one object over the existing
// renderer modules, which the client reaches only through the port. Only
// src/app/render_browser.ts imports this module.

import { rBindScene, rBound, rSetDebugServer } from "../core/draw/r_bind.ts";
import { rBeginView, rCheckQuality, rRenderView } from "./gl_rmain.ts";
import { dFlushCaches, rInit, rNewMap } from "./gl_rmisc.ts";
import { rTranslatePlayerSkin } from "./gl_playerskin.ts";
import { rPushDlights } from "./gl_rlight.ts";
import { rWarmupCancel, rWarmupStart, rWarmupWhenReady } from "./gl_warmup.ts";
import { skyLoadSkyBox } from "./gl_sky.ts";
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
} from "./r_part.ts";
import { rOrigin, vpn, vright, vup } from "../core/draw/render.ts";
import { glUpdateTextureFiltering } from "./glquake.ts";
import { glModelUploader } from "./gl_model_upload.ts";
import { rWarpScreen } from "./gl_screenwarp.ts";
import { rGammaCorrect } from "./gl_gamma.ts";
import { rDraw2D } from "./gl_draw2d.ts";
import { dynresHeld, vidDynResFrame } from "./vid_dynres.ts";
import { partCapFrame } from "./r_part_cap.ts";
import { isXRActive, vid_vsync } from "../platform/vid_state.ts";
import { rState } from "./r_state.ts";
import { rReadViewBuffers } from "./gl_viewbuffers.ts";
import {
  gputime,
  rGPUTimeBeginFrame,
  rGPUTimeEndFrame,
  rGPUTimeInit,
} from "./gl_gputime.ts";
import type {
  ParticleSink,
  Renderer,
  RenderFeedback,
  RenderSession,
} from "../core/draw/render_port.ts";
import { rParticleWeather } from "./r_part_script.ts";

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
    rPushDlights(frame, rBound.rWorld);
    rRenderView();
  },
  endFrame(frame) {
    // Ironwail r_waterwarp 1 (R_WarpScaleView): warp the 3D view while
    // underwater (or while the server forces it)
    rWarpScreen(frame.time, frame.forceunderwater);
    // QuakeSpasm GLSLGamma_GammaCorrect: gamma and contrast on the finished
    // view
    rGammaCorrect();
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
 * The three.js renderer: the port, plus the camera and scene src/app/main.ts hands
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

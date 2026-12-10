// Origin: Icaro
// The three.js implementation of the Renderer port
// (docs/design/engine-interfaces.md 2.1 to 2.5): one object over the existing
// renderer modules, which the client reaches only through the port. Only
// src/app/render_browser.ts imports this module.

import { R_BindScene, r_bound, R_SetDebugServer } from "../core/draw/r_bind.ts";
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
import { r_origin, vpn, vright, vup } from "../core/draw/render.ts";
import { glUpdateTextureFiltering } from "./glquake.ts";
import { glModelUploader } from "./gl_model_upload.ts";
import { rWarpScreen } from "./gl_screenwarp.ts";
import { rGammaCorrect } from "./gl_gamma.ts";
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
  warmup: (frame) => rWarmupStart(r_bound.r_world, frame.fog),
  whenWarm: rWarmupWhenReady,
  cancelWarmup: rWarmupCancel,
  translatePlayerSkin: rTranslatePlayerSkin,
  loadSkyBox: skyLoadSkyBox,
  setDebugServer: R_SetDebugServer,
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
  r_origin,
  vpn,
  vright,
  vup,
  get rFrameCount() {
    return rState.rFrameCount;
  },
  get gpu_status() {
    return gputime.status;
  },
  get gpu_samples() {
    return gputime.samples;
  },
  get gpu_total_ms() {
    return gputime.total_ms;
  },
};

const renderer: Renderer = {
  bind: R_BindScene,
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
    rPushDlights(frame, r_bound.r_world);
    rRenderView();
  },
  endFrame(frame) {
    // Fitz/QS r_waterwarp 1: warp the 3D view while underwater (or while
    // the server forces it)
    rWarpScreen(frame.time, frame.forceunderwater);
    // QuakeSpasm GLSLGamma_GammaCorrect: gamma and contrast on the finished
    // view
    rGammaCorrect();
    rGPUTimeEndFrame();
  },
  readViewBuffers: rReadViewBuffers,
  textureModeChanged: glUpdateTextureFiltering,
  shutdown() {
    // VID_Shutdown (platform) releases the WebGPU/WebGL device; the scene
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

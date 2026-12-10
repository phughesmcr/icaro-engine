// Origin: Icaro
// The three.js implementation of the Renderer port
// (docs/design/engine-interfaces.md 2.1 to 2.5): one object over the existing
// renderer modules, which the client reaches only through the port. Only
// src/app/render_browser.ts imports this module.

import { R_BindScene, r_bound, R_SetDebugServer } from "../core/draw/r_bind.ts";
import { R_BeginView, R_CheckQuality, R_RenderView } from "./gl_rmain.ts";
import { D_FlushCaches, R_Init, R_NewMap } from "./gl_rmisc.ts";
import { R_TranslatePlayerSkin } from "./gl_playerskin.ts";
import { R_PushDlights } from "./gl_rlight.ts";
import {
  R_WarmupCancel,
  R_WarmupStart,
  R_WarmupWhenReady,
} from "./gl_warmup.ts";
import { Sky_LoadSkyBox } from "./gl_sky.ts";
import {
  R_BlobExplosion,
  R_ClearParticles,
  R_EntityParticles,
  R_LavaSplash,
  R_ParticleExplosion,
  R_ParticleExplosion2,
  R_RocketTrail,
  R_RunParticleEffect,
  R_TeleportSplash,
} from "./r_part.ts";
import { r_origin, vpn, vright, vup } from "../core/draw/render.ts";
import { GL_UpdateTextureFiltering } from "./glquake.ts";
import { GL_ModelUploader } from "./gl_model_upload.ts";
import { R_WarpScreen } from "./gl_screenwarp.ts";
import { R_GammaCorrect } from "./gl_gamma.ts";
import { DynRes_Held, VID_DynResFrame } from "./vid_dynres.ts";
import { partCapFrame } from "./r_part_cap.ts";
import { isXRActive, vid_vsync } from "../platform/vid_state.ts";
import { r_state } from "./r_state.ts";
import { R_ReadViewBuffers } from "./gl_viewbuffers.ts";
import {
  gputime,
  R_GPUTime_BeginFrame,
  R_GPUTime_EndFrame,
  R_GPUTime_Init,
} from "./gl_gputime.ts";
import type {
  ParticleSink,
  Renderer,
  RenderFeedback,
  RenderSession,
} from "../core/draw/render_port.ts";
import { R_ParticleWeather } from "./r_part_script.ts";

const session: RenderSession = {
  newMap: R_NewMap,
  clearMemory: D_FlushCaches,
  warmup: (frame) => R_WarmupStart(r_bound.r_world, frame.fog),
  whenWarm: R_WarmupWhenReady,
  cancelWarmup: R_WarmupCancel,
  translatePlayerSkin: R_TranslatePlayerSkin,
  loadSkyBox: Sky_LoadSkyBox,
  setDebugServer: R_SetDebugServer,
};

const particles: ParticleSink = {
  runParticleEffect: R_RunParticleEffect,
  rocketTrail: R_RocketTrail,
  entityParticles: R_EntityParticles,
  particleExplosion: R_ParticleExplosion,
  particleExplosion2: R_ParticleExplosion2,
  blobExplosion: R_BlobExplosion,
  lavaSplash: R_LavaSplash,
  teleportSplash: R_TeleportSplash,
  particleWeather: R_ParticleWeather,
  clear: R_ClearParticles,
};

const feedback: RenderFeedback = {
  r_origin,
  vpn,
  vright,
  vup,
  get r_framecount() {
    return r_state.r_framecount;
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
    R_Init();
    R_GPUTime_Init(); // Icaro: r_gputime
  },
  models: GL_ModelUploader,
  session,
  particles,
  feedback,
  beginView: R_BeginView,
  beginFrame(maxfps, timedemo, now) {
    R_GPUTime_BeginFrame();
    R_CheckQuality();
    const hold = DynRes_Held(timedemo, isXRActive(), vid_vsync.value);
    VID_DynResFrame(maxfps, hold, now);
    partCapFrame(maxfps, hold, now);
  },
  renderView(frame) {
    R_PushDlights(frame, r_bound.r_world);
    R_RenderView();
  },
  endFrame(frame) {
    // Fitz/QS r_waterwarp 1: warp the 3D view while underwater (or while
    // the server forces it)
    R_WarpScreen(frame.time, frame.forceunderwater);
    // QuakeSpasm GLSLGamma_GammaCorrect: gamma and contrast on the finished
    // view
    R_GammaCorrect();
    R_GPUTime_EndFrame();
  },
  readViewBuffers: R_ReadViewBuffers,
  textureModeChanged: GL_UpdateTextureFiltering,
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
      return r_state.camera;
    },
    get scene() {
      return r_state.scene;
    },
  };
}

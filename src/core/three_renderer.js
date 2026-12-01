// Not in C. The three.js implementation of the Renderer port
// (docs/engine-interfaces.md 2.1 to 2.5): one object over the existing
// renderer modules, which the client reaches only through the port. Only
// src/app/render_browser.js imports this module; 2F moves it to src/render/.

import { R_BindScene, R_SetDebugServer, r_world } from "./r_bind.ts";
import {
  camera,
  R_BeginView,
  R_CheckQuality,
  R_RenderView,
  scene,
} from "./gl_rmain.js";
import {
  D_FlushCaches,
  R_Init,
  R_NewMap,
  R_TranslatePlayerSkin,
} from "./gl_rmisc.js";
import { R_PushDlights } from "./gl_rlight.js";
import {
  R_WarmupCancel,
  R_WarmupStart,
  R_WarmupWhenReady,
} from "./gl_warmup.js";
import { Sky_LoadSkyBox } from "./gl_sky.js";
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
} from "./r_part.js";
import { r_origin, vpn, vright, vup } from "./render.js";
import { GL_UpdateTextureFiltering, r_framecount } from "./glquake.js";
import { GL_ModelUploader } from "./gl_model_upload.js";
import { R_WarpScreen, R_WaterWarp_Init } from "./gl_screenwarp.js";
import { R_GammaCorrect } from "./gl_gamma.js";
import { DynRes_Held, VID_DynResFrame } from "./vid_dynres.js";
import { isXRActive, vid_vsync } from "../platform/vid_state.ts";

/** @type {import("./render_port.ts").RenderSession} */
const session = {
  newMap: R_NewMap,
  clearMemory: D_FlushCaches,
  warmup: (frame) => R_WarmupStart(r_world, frame.fog),
  whenWarm: R_WarmupWhenReady,
  cancelWarmup: R_WarmupCancel,
  translatePlayerSkin: R_TranslatePlayerSkin,
  loadSkyBox: Sky_LoadSkyBox,
  setDebugServer: R_SetDebugServer,
};

/** @type {import("./render_port.ts").ParticleSink} */
const particles = {
  runParticleEffect: R_RunParticleEffect,
  rocketTrail: R_RocketTrail,
  entityParticles: R_EntityParticles,
  particleExplosion: R_ParticleExplosion,
  particleExplosion2: R_ParticleExplosion2,
  blobExplosion: R_BlobExplosion,
  lavaSplash: R_LavaSplash,
  teleportSplash: R_TeleportSplash,
  clear: R_ClearParticles,
};

/** @type {import("./render_port.ts").RenderFeedback} */
const feedback = {
  r_origin,
  vpn,
  vright,
  vup,
  get r_framecount() {
    return r_framecount;
  },
};

/** @type {import("./render_port.ts").Renderer} */
const renderer = {
  bind: R_BindScene,
  init() {
    // gl_rmisc.c R_Init: registers the model uploader (GL_ModelUpload_Init),
    // the renderer cvars and commands, and builds the scene and camera.
    R_Init();
    // r_waterwarp (Ironwail gl_rmisc.c R_Init); SCR_Init registered it
    // before the port, so the headless host had it too.
    R_WaterWarp_Init();
  },
  models: GL_ModelUploader,
  session,
  particles,
  feedback,
  beginView: R_BeginView,
  beginFrame(maxfps, timedemo) {
    R_CheckQuality();
    VID_DynResFrame(
      maxfps,
      DynRes_Held(timedemo, isXRActive(), vid_vsync.value),
    );
  },
  renderView(frame) {
    R_PushDlights(frame, r_world);
    R_RenderView();
  },
  endFrame(frame) {
    // Fitz/QS r_waterwarp 1: warp the 3D view while underwater
    R_WarpScreen(frame.time);
    // QuakeSpasm GLSLGamma_GammaCorrect: gamma and contrast on the finished
    // view
    R_GammaCorrect();
  },
  textureModeChanged: GL_UpdateTextureFiltering,
  shutdown() {
    // VID_Shutdown (platform) releases the WebGPU/WebGL device; the scene
    // graph has nothing of its own to free.
  },
};

/**
 * The three.js renderer: the port, plus the camera and scene main.js hands
 * to WebXR (2.3: no three.js type appears in the port). Both are null until
 * renderer.init has run.
 */
export function createThreeRenderer() {
  return {
    renderer,
    get camera() {
      return camera;
    },
    get scene() {
      return scene;
    },
  };
}

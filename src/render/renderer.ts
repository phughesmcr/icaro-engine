// Origin: Icaro
// The three.js implementation of the Renderer port
// (docs/design/engine-interfaces.md 2.1 to 2.5): one object over the existing
// renderer modules, which the client reaches only through the port. Only
// apps/web/src/render_browser.ts imports this module.

import { rBindScene, rBound, rSetDebugServer } from "./bound.ts";
import { backendScene } from "./scene.ts";
import { rCheckQuality } from "./scene_passes.ts";
import { viewBegin } from "./frontend/view_setup.ts";
import { dFlushCaches, rInit, rNewMap } from "./startup.ts";
import {
  playerSkinsRefilter,
  playerSkinsTranslate,
} from "./frontend/player_skin.ts";
import { rPushDlights } from "./frontend/dynamic_light.ts";
import { rWorldWarmup } from "./world_load.ts";
import { rWarmupCancel, rWarmupStart, rWarmupWhenReady } from "./warmup.ts";
import { skyLoadSkyBox } from "./frontend/sky.ts";
import { rOrigin, vpn, vright, vup } from "./frontend/refdef.ts";
import { glUpdateTextureFiltering } from "./definitions.ts";
import { glModelUploader } from "./frontend/model_upload.ts";
import { rDraw2D } from "./draw2d_pass.ts";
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
import { viewPassesDraw } from "./frontend/view_passes.ts";
import { gputime, rGPUTimeInit } from "./gpu_time.ts";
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
    rWarmupStart(rWorldWarmup(), threeTables.view);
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
  beginView: (vieworg) => viewBegin(rState, vieworg, rBound.rWorld),
  beginFrame(maxfps, timedemo, now) {
    rCheckQuality();
    backendScene.beginFrame(maxfps, timedemo, now);
    partCapFrame(
      maxfps,
      dynresHeld(timedemo, isXRActive(), vid_vsync.value),
      now,
    );
  },
  renderView(frame) {
    // WebXR has one view, and draws no targets
    const later = frame.viewsdrawn > 0 || frame.viewtarget !== null;
    if (later && isXRActive()) return;
    viewRecordFill(threeTables.view, frame, rBound.rWorld);
    rPushDlights(frame, rBound.rWorld, rState.rFrameCount);
    viewPassesDraw(
      backendScene,
      rState,
      frame,
      rBound.rWorld,
      rBound.rDebugserver,
    );
  },
  endFrame(frame) {
    // endFrame runs on frames with no view too: software emulation's lookup
    // table reads signon
    viewRecordSignon(threeTables.view, frame, rBound.rWorld);
    backendScene.present();
  },
  draw2D: rDraw2D,
  readViewBuffers: rReadViewBuffers,
  textureModeChanged() {
    glUpdateTextureFiltering();
    playerSkinsRefilter();
  },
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

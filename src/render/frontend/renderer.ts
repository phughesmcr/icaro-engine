// Origin: Icaro; WinQuake/gl_rmisc.c
// The front-end's Renderer port over a backend's Scene
// (docs/design/stage-6-contracts.md): it fills the scene's tables from the
// client's frame and world, and tells the backend when to draw them.
// apps/web/src/render_browser.ts gives it the three.js backend.

import { cmdAddCommand } from "../../console/cmd.ts";
import { partCapFrame } from "../../fx/particle_cap.ts";
import { rReadPointFileF } from "../../fx/particles.ts";
import { isXRActive, vid_vsync } from "../../platform/vid_state.ts";
import type {
  DebugServerView,
  Renderer,
  RenderFeedback,
  RenderFrame,
  RenderSession,
  RenderWorld,
} from "../../platform/ports/render_port.ts";
import type { Scene } from "../../platform/ports/scene_port.ts";
import { dynresHeld } from "../../util/dynres.ts";
import { rPushDlights } from "./dynamic_light.ts";
import { glModelUploader, modelUploadBind } from "./model_upload.ts";
import { newMap } from "./new_map.ts";
import {
  playerSkinsBind,
  playerSkinsRefilter,
  playerSkinsTranslate,
} from "./player_skin.ts";
import { qualityCheck } from "./quality.ts";
import { rOrigin, vpn, vright, vup } from "./refdef.ts";
import { skyBind, skyLoadSkyBox, skyNewMap } from "./sky.ts";
import { frontInit, timeRefresh } from "./startup.ts";
import { frontState } from "./state.ts";
import { viewPassesDraw } from "./view_passes.ts";
import {
  viewRecordFill,
  viewRecordFog,
  viewRecordSignon,
} from "./view_record.ts";
import { viewBegin } from "./view_setup.ts";

/** The renderer that draws through `scene`. One a process: its state is. */
export function createRenderer(scene: Scene): Renderer {
  // the client's, once bound
  let bound: RenderFrame | null = null;
  let world: RenderWorld | null = null;
  let debugServer: DebugServerView | null = null;

  // the model loader uploads with the scene's resources, the instance fill
  // makes the player skins with them, and the sky its layers and box
  const { resources } = scene;
  modelUploadBind(resources);
  playerSkinsBind(resources);
  skyBind(resources);

  const session: RenderSession = {
    /** @see WinQuake/gl_rmisc.c R_NewMap */
    newMap(cl) {
      newMap(scene, frontState, cl, bound);
      // Fog_NewMap (Ironwail gl_rmisc.c R_NewMap) runs client-side, before
      // newMap, so the warm-up frame already carries the map's fog (#346).
      // johnfitz -- skybox in worldspawn
      skyNewMap(cl.worldmodel?.entities ?? null);
    },
    /** A no-op in GLQuake too. @see WinQuake/gl_rmisc.c D_FlushCaches */
    clearMemory() {},
    warmup(frame) {
      // the first frame's fog, as the record will have it
      viewRecordFog(scene.tables.view, frame.fog);
      scene.warmup();
    },
    whenWarm: (callback) => scene.whenWarm(callback),
    cancelWarmup: () => scene.cancelWarmup(),
    translatePlayerSkin: (playernum, colors) =>
      playerSkinsTranslate(playernum, colors, world?.entities ?? null),
    loadSkyBox: skyLoadSkyBox,
    setDebugServer(view) {
      debugServer = view;
    },
  };

  const feedback: RenderFeedback = {
    rOrigin,
    vpn,
    vright,
    vup,
    get rFrameCount() {
      return frontState.rFrameCount;
    },
    get gpuStatus() {
      return scene.gpuStatus;
    },
    get gpuSamples() {
      return scene.gpuSamples;
    },
    get gpuTotalMs() {
      return scene.gpuTotalMs;
    },
  };

  return {
    bind(frame, cl) {
      bound = frame;
      world = cl;
    },
    init() {
      scene.init();
      frontInit();
      cmdAddCommand(
        "timerefresh",
        () => timeRefresh(scene, bound, world, debugServer),
      );
      cmdAddCommand("pointfile", rReadPointFileF);
    },
    models: glModelUploader,
    session,
    feedback,
    beginView: (vieworg) => viewBegin(frontState, vieworg, world),
    beginFrame(maxfps, timedemo, now) {
      qualityCheck();
      scene.beginFrame(maxfps, timedemo, now);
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
      viewRecordFill(scene.tables.view, frame, world);
      rPushDlights(frame, world, frontState.rFrameCount);
      viewPassesDraw(scene, frontState, frame, world, debugServer);
    },
    endFrame(frame) {
      // endFrame runs on frames with no view too: software emulation's lookup
      // table reads signon
      viewRecordSignon(scene.tables.view, frame, world);
      scene.present();
    },
    draw2D: () => scene.draw2D(),
    readViewBuffers: (width, height) => scene.readViewBuffers(width, height),
    textureModeChanged() {
      resources.textureModeChanged();
      playerSkinsRefilter();
    },
    shutdown() {
      // vidShutdown (platform) releases the WebGPU/WebGL device; the scene
      // graph has nothing of its own to free.
    },
  };
}

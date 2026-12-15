// Origin: Icaro
// The three.js backend's whole Scene (src/platform/ports/scene_port.ts): its
// resources and tables (three_scene.ts) with the passes (scene_passes.ts), the
// 2D, the warm-up and the GPU timer. Apart from three_scene.ts, which the
// modules the passes draw with import.

import type { Scene } from "../platform/ports/scene_port.ts";
import { rDraw2D } from "./draw2d_pass.ts";
import { gputime, rGPUFinish } from "./gpu_time.ts";
import { rBeginFrame, rDrawPass, rEndFrame, rInit } from "./scene_passes.ts";
import { threeScene } from "./three_scene.ts";
import { rReadViewBuffers } from "./view_buffers.ts";
import { rWarmupCancel, rWarmupStart, rWarmupWhenReady } from "./warmup.ts";
import { rWorldWarmup } from "./world_load.ts";

export const backendScene: Scene = {
  ...threeScene,
  init: rInit,
  beginFrame: rBeginFrame,
  draw: rDrawPass,
  present: rEndFrame,
  draw2D: rDraw2D,
  warmup: () => rWarmupStart(rWorldWarmup(), threeScene.tables.view),
  whenWarm: rWarmupWhenReady,
  cancelWarmup: rWarmupCancel,
  readViewBuffers: rReadViewBuffers,
  finish: rGPUFinish,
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

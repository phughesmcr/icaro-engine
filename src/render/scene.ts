// Origin: Icaro
// The three.js backend's whole Scene (src/platform/ports/scene_port.ts): its
// resources and tables (three_scene.ts) with the passes (scene_passes.ts).
// Apart from three_scene.ts, which the modules the passes draw with import.

import type { Scene } from "../platform/ports/scene_port.ts";
import { rBeginFrame, rDrawPass, rEndFrame } from "./scene_passes.ts";
import { threeScene } from "./three_scene.ts";

export const backendScene: Scene = {
  ...threeScene,
  beginFrame: rBeginFrame,
  draw: rDrawPass,
  present: rEndFrame,
};

// Origin: Icaro
// Builds the browser's renderer (docs/design/stage-6-contracts.md): the
// front-end over the three.js backend, which may not import each other. The
// only importer of the backend, imported only by compose.ts. Dedicated and
// headless hosts don't import it, so they never load three.js through the
// client.

import type { Renderer } from "../../../src/platform/ports/render_port.ts";
import { createRenderer } from "../../../src/render/frontend/renderer.ts";
import { rState } from "../../../src/render/render_state.ts";
import { backendScene } from "../../../src/render/scene.ts";

/**
 * The Renderer port, and the camera and scene compose hands to WebXR (no
 * three.js type appears in the port), which are null until renderer.init has
 * run.
 */
export function rCreateBrowserRenderer() {
  const renderer: Renderer = createRenderer(backendScene);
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

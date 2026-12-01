// Not in C. Builds the browser's renderer (docs/engine-interfaces.md 2.5):
// the only importer of the three.js implementation, imported only by
// main.js. Dedicated and headless hosts don't import it, so they never load
// three.js through the client.

import { createThreeRenderer } from "../core/three_renderer.js"; // 2F: src/render/

/** { renderer, camera, scene }: the port, and the camera and scene for XR. */
export function R_CreateBrowserRenderer() {
  return createThreeRenderer();
}

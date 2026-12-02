// @ts-nocheck: typed in phase 5 step 5T (docs/architecture-plan.md)
// Not in C. Builds the browser's renderer (docs/engine-interfaces.md 2.5):
// the only importer of the three.js implementation, imported only by
// main.js. Dedicated and headless hosts don't import it, so they never load
// three.js through the client.

import { createThreeRenderer } from "../render/three_renderer.ts";

/** { renderer, camera, scene }: the port, and the camera and scene for XR. */
export function R_CreateBrowserRenderer() {
  return createThreeRenderer();
}

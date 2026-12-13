// Origin: Icaro
// Builds the browser's renderer (docs/design/engine-interfaces.md 2.5):
// the only importer of the three.js implementation, imported only by
// engine_start.ts. Dedicated and headless hosts don't import it, so they
// never load three.js through the client.

import { createThreeRenderer } from "../../../src/render/renderer.ts";

/** { renderer, camera, scene }: the port, and the camera and scene for XR. */
export function rCreateBrowserRenderer(): ReturnType<
  typeof createThreeRenderer
> {
  return createThreeRenderer();
}

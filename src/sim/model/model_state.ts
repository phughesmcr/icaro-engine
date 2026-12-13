/**
 * Shared model-loading globals (`loadmodel`, `rNotextureMip`, sky layers,
 * `modNumKnown`, and web `uploader`) owned on one plain state object under
 * their C names.
 *
 * Imports only types so loaders and the renderer can import it without
 * changing module load order. Every field is initialized in a fixed order and
 * accessed directly with no wrapper overhead.
 *
 * Origin: WinQuake/gl_model.c; WinQuake/gl_rmain.c; WinQuake/gl_warp.c
 *
 * @module
 */

import type { Model, Texture } from "./types.ts";
import type {
  GpuTexture,
  ModelUploader,
} from "../../platform/ports/render_port.ts";

/** Shared model-loading state (GLQuake `gl_model.c`, `gl_rmain.c`, `gl_warp.c`). */
export interface ModelState {
  /** Model currently being loaded (`modLoadModel` and the per-format loaders). */
  loadmodel: Model | null;
  /**
   * Checkerboard fallback for missing textures (`rInitTextures`); its
   * `glTexture` is attached by the renderer's uploader when present.
   * @see WinQuake/gl_rmain.c r_notexture_mip
   */
  rNotextureMip: Texture | null;
  /** Back opaque sky layer (`rInitSky`); cleared by `modClearAll`. */
  solidskytexture: GpuTexture | null;
  /** Front alpha-blended sky layer (`rInitSky`). */
  alphaskytexture: GpuTexture | null;
  /**
   * Number of slots in `modKnown` (`mod_shared.ts`) in use (`modFindName` increments it).
   * @see WinQuake/gl_model.c mod_numknown
   */
  modNumKnown: number;
  /**
   * Web-only: renderer `ModelUploader` (`docs/design/engine-interfaces.md` 2.2),
   * registered by `Renderer.init` through `modRegisterUploader`. Dedicated
   * servers, the headless host, and renderer-free tests leave it `null` so
   * model loading builds pure CPU data without pulling `three` or `gl_*`.
   */
  uploader: ModelUploader | null;
}

/** Creates a fresh, zeroed `ModelState` instance with fixed property order. */
export function createModelState(): ModelState {
  return {
    loadmodel: null,
    rNotextureMip: null,
    solidskytexture: null,
    alphaskytexture: null,
    modNumKnown: 0,
    uploader: null,
  };
}

/** The engine-wide model-loading state (GLQuake `gl_model.c`, `gl_rmain.c`, `gl_warp.c`). */
export const modelState: ModelState = createModelState();

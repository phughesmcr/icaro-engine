/**
 * Shared model-loading globals (`loadmodel`, `r_notexture_mip`, sky layers,
 * `mod_numknown`, and web `uploader`) owned on one plain state object under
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

import type { model_t, texture_t } from "./mod_types.ts";
import type {
  GpuTexture,
  gpuTexture,
  GpuTextureSlots,
  ModelUploader,
} from "../render_port.ts";

export type {
  GpuTexture,
  gpuTexture,
  GpuTextureSlots,
  model_t,
  ModelUploader,
  texture_t,
};

/** Shared model-loading state (GLQuake `gl_model.c`, `gl_rmain.c`, `gl_warp.c`). */
export interface model_state_t {
  /** Model currently being loaded (`Mod_LoadModel` and the per-format loaders). */
  loadmodel: model_t | null;
  /**
   * Checkerboard fallback for missing textures (`R_InitTextures`); its
   * `gl_texture` is attached by the renderer's uploader when present.
   */
  r_notexture_mip: texture_t | null;
  /** Back opaque sky layer (`R_InitSky`); cleared by `Mod_ClearAll`. */
  solidskytexture: GpuTexture | null;
  /** Front alpha-blended sky layer (`R_InitSky`). */
  alphaskytexture: GpuTexture | null;
  /** Number of slots in `mod_known` (`mod_shared.ts`) in use (`Mod_FindName` increments it). */
  mod_numknown: number;
  /**
   * Web-only: renderer `ModelUploader` (`docs/design/engine-interfaces.md` 2.2),
   * registered by `Renderer.init` through `Mod_RegisterUploader`. Dedicated
   * servers, the headless host, and renderer-free tests leave it `null` so
   * model loading builds pure CPU data without pulling `three` or `gl_*`.
   */
  uploader: ModelUploader | null;
}

/** Creates a fresh, zeroed `model_state_t` instance with fixed property order. */
export function createModelState(): model_state_t {
  return {
    loadmodel: null,
    r_notexture_mip: null,
    solidskytexture: null,
    alphaskytexture: null,
    mod_numknown: 0,
    uploader: null,
  };
}

/** The engine-wide model-loading state (GLQuake `gl_model.c`, `gl_rmain.c`, `gl_warp.c`). */
export const model_state: model_state_t = createModelState();

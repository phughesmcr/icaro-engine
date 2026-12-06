// Origin: WinQuake/gl_model.c; WinQuake/gl_rmain.c; WinQuake/gl_warp.c
// The model-loading globals gl_model.c defines (loadmodel) and the texture
// globals gl_rmain.c and gl_warp.c keep for it (r_notexture_mip and the two
// sky layers). In C each is a plain global; here they are the fields of one
// object the model loader (model.ts, mod_shared.ts, mod_brush.ts,
// mod_alias.ts) owns, under the C names, so the code still reads against the
// reference. mod_numknown is gl_model.c's; uploader is web-only.
//
// This module imports only types, so the loaders and the renderer can import
// it without changing which modules load, or in which order. The object is
// plain data, every field initialised here in a fixed order and none behind
// an accessor. Mod_LoadMD5Files switches loadmodel around the MD5 load, so
// a loader reads it afresh after anything that can load another model.

import type { model_t, texture_t } from "./mod_types.ts";
import type { GpuTexture, ModelUploader } from "../render_port.ts";

export interface model_state_t {
  /** the model being loaded (Mod_LoadModel and the per-format loaders) */
  loadmodel: model_t | null;
  /**
   * the checkerboard for missing textures (R_InitTextures); its gl_texture
   * is attached by the renderer's uploader when there is one
   */
  r_notexture_mip: texture_t | null;
  /** the sky's back layer (R_InitSky); Mod_ClearAll clears it */
  solidskytexture: GpuTexture | null;
  /** the sky's front, alpha-blended layer (R_InitSky) */
  alphaskytexture: GpuTexture | null;
  /** models in mod_known (mod_shared.ts) in use; Mod_FindName adds them */
  mod_numknown: number;
  /**
   * Web-only: the renderer's ModelUploader (docs/design/engine-interfaces.md 2.2),
   * registered by Renderer.init through Mod_RegisterUploader. Dedicated
   * servers, the headless host and tests without a renderer leave it null,
   * so model loading builds pure CPU data without pulling three or gl_*
   * modules.
   */
  uploader: ModelUploader | null;
}

/** The model-loading state (GLQuake gl_model.c, gl_rmain.c, gl_warp.c). */
export const model_state: model_state_t = {
  loadmodel: null,
  r_notexture_mip: null,
  solidskytexture: null,
  alphaskytexture: null,
  mod_numknown: 0,
  uploader: null,
};

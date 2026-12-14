// Origin: QuakeSpasm Quake/gl_texmgr.c; Ironwail Quake/gl_texmgr.c
// The Quake side of the model uploader's texture loads: the handle a load
// makes belongs to the model being loaded (modClearAll frees it), and a
// sprite frame's RGBA gets TexMgr_AlphaEdgeFix before it goes up. The backend
// makes the textures behind SceneResources (model_upload.ts threeResources).

import { texmgrAlphaEdgeFix } from "../../fs/image.ts";
import { modelState } from "../../sim/model/model_state.ts";
import type { SceneResources } from "../../platform/ports/scene_port.ts";

/**
 * Adds a texture handle to the model being loaded, which modClearAll frees
 * (cache.ts clearAll), and returns it. Outside a model load it is the caller's.
 */
export function uploadOwn(handle: number): number {
  const loadmodel = modelState.loadmodel;
  if (loadmodel !== null) loadmodel._textures.add(handle);
  return handle;
}

/** ModelUploader.loadTexture: a paletted texture the loading model owns. */
export function uploadTexture(
  resources: SceneResources,
  name: string,
  width: number,
  height: number,
  data: Uint8Array,
  mipmap: boolean,
  alpha: boolean,
  splitFullbright: boolean,
  keepBase: boolean,
  fence: boolean,
): number {
  return uploadOwn(resources.createPalettedTexture({
    name,
    width,
    height,
    pixels: data,
    mipmap,
    alpha,
    splitFullbright,
    keepBase,
    fence,
  }));
}

/**
 * ModelUploader.loadSpriteRGBA: a sprite frame's RGBA, its transparent texels'
 * colour bled in from their neighbours, as a mipmapped texture the loading
 * model owns. `data` may be longer than the frame; it is copied, not changed.
 * A 32-bit sprite frame (QSS gl_model.c, spr32) is TexMgr_LoadImage's SRC_RGBA
 * with TEXPREF_ALPHA and TEXPREF_NOPICMIP, so no gl_picmip.
 * @see QuakeSpasm Quake/gl_texmgr.c TexMgr_AlphaEdgeFix
 */
export function uploadSpriteRGBA(
  resources: SceneResources,
  name: string,
  width: number,
  height: number,
  data: Uint8Array,
): number {
  const rgba = data.slice(0, width * height * 4);
  texmgrAlphaEdgeFix(rgba, width, height);
  return uploadOwn(resources.createTexture({
    name,
    width,
    height,
    pixels: rgba,
    mipmap: true,
  }));
}

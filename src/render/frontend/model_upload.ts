// Origin: WinQuake/gl_warp.c; WinQuake/gl_model.c; QuakeSpasm Quake/gl_texmgr.c; QuakeSpasm Quake/gl_sky.c; QuakeSpasm Quake/gl_model.c; Ironwail Quake/gl_texmgr.c
// The model loader's uploader (load.ts modRegisterUploader), split out of the
// loaders (brush.ts, alias.ts, sprite.ts) so a host with no renderer loads
// models without it. It makes the pixels, the polygons and the mesh streams,
// and the backend makes the textures and meshes from them behind
// SceneResources. The handle a load makes belongs to the model being loaded
// (modClearAll frees it).

import { cvarRegisterVariable } from "../../console/cvar.ts";
import { texmgrAlphaEdgeFix } from "../../fs/image.ts";
import type { ModelUploader } from "../../platform/ports/render_port.ts";
import type { SceneResources } from "../../platform/ports/scene_port.ts";
import { d8to24table, vid } from "../../platform/vid_state.ts";
import { BSPVERSION_QUAKE64 } from "../../sim/model/bspfile.ts";
import { modRegisterUploader } from "../../sim/model/load.ts";
import { modelState } from "../../sim/model/model_state.ts";
import type { MSurface, Texture } from "../../sim/model/types.ts";
import { aliasMakeDisplayLists } from "./alias_mesh.ts";
import { glLoadSkelModel, modLoadMD5MeshModel } from "./md5_mesh.ts";
import {
  gl_subdivide_size,
  r_nolerp_list,
  r_noshadow_list,
  r_novis,
} from "./refdef.ts";
import {
  glPolyForUnlitSurface,
  glSubdivideSurface,
  glWarpSetLoadmodel,
  rInitSky,
} from "./warp.ts";

let _resources: SceneResources | null = null;

/**
 * The resources glModelUploader uploads to: the backend binds its own when its
 * scene is made (three_scene.ts), before the uploader is registered.
 */
export function modelUploadBind(resources: SceneResources | null): void {
  _resources = resources;
}

function bound(): SceneResources {
  if (_resources === null) {
    throw new Error("modelUploadBind: no resources bound");
  }
  return _resources;
}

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

/**
 * Gives `fallback`, load.ts's rNotextureMip, its texture: the magenta and
 * black checkerboard, sampled nearest whatever gl_texturemode is. No model
 * owns it, so it lasts as long as the page.
 */
function createFallbackTexture(fallback: Texture): void {
  const rgba = new Uint8Array(16 * 16 * 4);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const index = (y * 16 + x) * 4;
      const alternate = (y < 8) !== (x < 8);
      rgba[index] = alternate === true ? 255 : 0;
      rgba[index + 1] = 0;
      rgba[index + 2] = alternate === true ? 255 : 0;
      rgba[index + 3] = 255;
    }
  }

  fallback.glTexture = bound().createTexture({
    name: "",
    width: 16,
    height: 16,
    pixels: rgba,
    mipmap: false,
    filter: "nearest",
    raw: true,
  });
}

/**
 * ModelUploader.initSky: splits the sky texture into its two layers, which the
 * loading model owns. A texture too small to split leaves no sky: modClearAll
 * already freed the last map's.
 * @see QuakeSpasm Quake/gl_sky.c Sky_LoadTexture
 */
function initSky(tx: Texture): void {
  const loadmodel = modelState.loadmodel;
  // QuakeSpasm Sky_LoadTexture: the solid layer is the right half and the
  // alpha layer the left half, at whatever size the texture is (id assumed
  // 256x128). warp.ts rInitSky warns for other sizes and returns null
  // when the texture is too small to split (width < 2 or height < 1).
  // tx.pixels starts at the mip level 0 data, so the offset is 0.
  const mt = {
    // loadTextures sets pixels for every texture it loads
    data: tx.pixels!,
    offsets: [0],
    width: tx.width,
    height: tx.height,
    name: tx.name,
    // QuakeSpasm Mod_LoadTextures: Sky_LoadTextureQ64 for a Quake 64 map
    quake64: loadmodel !== null && loadmodel.bspversion === BSPVERSION_QUAKE64,
  };
  const layers = rInitSky(mt, d8to24table);
  if (layers === null) return;

  const resources = bound();
  const { width, height } = layers;
  // GL_LINEAR whatever gl_texturemode is (WinQuake/gl_warp.c R_InitSky)
  const solid = uploadOwn(resources.createTexture({
    name: "",
    width,
    height,
    pixels: layers.solid,
    mipmap: false,
    filter: "linear",
  }));
  const alpha = uploadOwn(resources.createTexture({
    name: "",
    width,
    height,
    pixels: layers.alpha,
    mipmap: false,
    filter: "linear",
  }));
  resources.setSkyLayers(solid, alpha);
}

/**
 * The renderer's ModelUploader (docs/design/engine-interfaces.md 2.2): the GPU
 * texture and mesh calls model loading makes. Renderer.models.
 */
export const glModelUploader: ModelUploader = {
  initCvars: () => {
    cvarRegisterVariable(gl_subdivide_size);
  },
  disposeTexture: (handle) => bound().disposeTexture(handle),
  createFallbackTexture,
  loadTexture: (name, width, height, data, mipmap, alpha, split, keep, fence) =>
    uploadTexture(
      bound(),
      name,
      width,
      height,
      data,
      mipmap,
      alpha,
      split,
      keep,
      fence,
    ),
  loadSpriteRGBA: (name, width, height, data) =>
    uploadSpriteRGBA(bound(), name, width, height, data),
  loadExternalTexture: (handle, base, glow, mask) =>
    bound().loadExternalTexture(handle, base, glow, mask),
  loadExternalSkin: (handle, name) => bound().loadExternalSkin(handle, name),
  subdivideSurface: (s: MSurface) => {
    glWarpSetLoadmodel(modelState.loadmodel);
    glSubdivideSurface(s);
  },
  polyForUnlitSurface: (s: MSurface) => {
    glWarpSetLoadmodel(modelState.loadmodel);
    glPolyForUnlitSurface(s);
  },
  // the front-end meshes an .mdl and gives the backend its streams
  makeAliasModelDisplayLists: (mod, hdr) =>
    aliasMakeDisplayLists(bound(), mod, hdr),
  // the renderer's part of an IQM: its mesh and skin
  loadSkelModel: (mod, hdr) => glLoadSkelModel(bound(), mod, hdr),
  // parses the rerelease's MD5 replacement and builds its streams
  loadMD5MeshModel: (mod, meshText, animText) =>
    modLoadMD5MeshModel(bound(), mod, meshText, animText),
  initSky,
  novis: () => r_novis.value,
  fullbright: () => vid.fullbright,
  nolerpList: () => r_nolerp_list.string,
  noshadowList: () => r_noshadow_list.string,
};

/**
 * Registers glModelUploader with load.ts (frontInit, through Renderer.init).
 * Not at import: only a host with a renderer has an uploader, so the
 * dedicated and headless hosts load models CPU-only.
 */
export function glModelUploadInit(): void {
  modRegisterUploader(glModelUploader);
}

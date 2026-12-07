/**
 * Thin C-API facade for the Quake model cache (`Mod_Init`, `Mod_ClearAll`,
 * `Mod_LoadModel`, `Mod_ForName`, `Mod_Extradata`, `Mod_PointInLeaf`,
 * `Mod_TouchModel`, `Mod_Print`, `R_InitTextures`, `Mod_RegisterUploader`),
 * delegating to `defaultModelCache` (`mod_shared.ts`) and wiring the brush,
 * alias, and sprite loaders.
 *
 * Origin: WinQuake/gl_model.c; WinQuake/gl_rmisc.c; QuakeSpasm Quake/gl_texmgr.c
 *
 * @module
 */

import { URL_SAFE } from "../../platform/trust.ts";
import type { CvarDesc } from "../../platform/vid_state.ts";
import { r_lavaalpha, r_slimealpha, r_telealpha } from "./mod_types.ts";
import type {
  mleaf_t,
  model_t,
  ModelCacheData,
  texture_t,
} from "./mod_types.ts";
import { COM_LoadFile } from "../pak/pak.ts";
import { Cvar_RegisterVariable } from "../console/cvar.ts";
import {
  external_ents,
  external_vis,
  Mod_LoadBrushModel,
} from "./mod_brush.ts";
import { Mod_LoadAliasModel, r_enhancedmodels } from "./mod_alias.ts";
import { Mod_LoadSpriteModel } from "./mod_sprite.ts";
import type { ModelUploader } from "../render_port.ts";
import {
  defaultModelCache,
  GL_CheckAnisotropy,
  GL_LoadTexture,
  MAX_MOD_KNOWN,
  Mod_AllocVisBuffers,
  Mod_DecompressVis,
  Mod_FindName,
  Mod_GetFullbright,
  Mod_GetNoLerpList,
  Mod_GetNoVis,
  Mod_HasUploader,
  Mod_InitSkyHook,
  Mod_LeafPVS,
  Mod_LoadClientAssets,
  Mod_LoadExternalSkinHook,
  Mod_LoadExternalTextureHook,
  Mod_LoadMD5MeshModelHook,
  Mod_MakeAliasModelDisplayListsHook,
  Mod_SetLoadClientAssets,
  Mod_SubdivideSurfaceHook,
  ModelCache,
  type ModelCacheOptions,
  type ModelLoaders,
  readString,
} from "./mod_shared.ts";

export {
  defaultModelCache,
  GL_CheckAnisotropy,
  GL_LoadTexture,
  MAX_MOD_KNOWN,
  Mod_AllocVisBuffers,
  Mod_DecompressVis,
  Mod_FindName,
  Mod_GetFullbright,
  Mod_GetNoLerpList,
  Mod_GetNoVis,
  Mod_HasUploader,
  Mod_InitSkyHook,
  Mod_LeafPVS,
  Mod_LoadClientAssets,
  Mod_LoadExternalSkinHook,
  Mod_LoadExternalTextureHook,
  Mod_LoadMD5MeshModelHook,
  Mod_MakeAliasModelDisplayListsHook,
  Mod_SetLoadClientAssets,
  Mod_SubdivideSurfaceHook,
  ModelCache,
  type ModelCacheOptions,
  type ModelLoaders,
  readString,
};

export type * from "./mod_shared.ts";

export { TexMgr_AlphaEdgeFix } from "../image.ts";

// Wire the format loaders onto defaultModelCache once model.ts loads.
defaultModelCache.setLoaders({
  loadFile: COM_LoadFile,
  loadAlias: Mod_LoadAliasModel,
  loadSprite: Mod_LoadSpriteModel,
  loadBrush: Mod_LoadBrushModel,
});

/** QuakeSpasm `gl_texmgr.c` anisotropic filtering cvar (live check runs via uploader hook). */
export const gl_texture_anisotropy: CvarDesc = {
  name: "gl_texture_anisotropy",
  string: "1",
  value: 1,
  archive: true,
  flags: URL_SAFE,
};

/**
 * Registers the renderer's GPU upload and mesh-building calls with the model
 * loader (`Renderer.init`). Passing `null` resets to pure CPU mode.
 */
export function Mod_RegisterUploader(uploader: ModelUploader | null): void {
  defaultModelCache.registerUploader(uploader);
}

/**
 * Creates or returns the checkerboard fallback `texture_t` (`R_InitTextures`),
 * attaching its GPU texture via the bound uploader when present.
 */
export function R_InitTextures(): texture_t {
  return defaultModelCache.initFallbackTexture();
}

/** Initializes the model cache and registers model-related cvars (`Mod_Init`). */
export function Mod_Init(): void {
  defaultModelCache.init();
  Cvar_RegisterVariable(gl_texture_anisotropy);
  Cvar_RegisterVariable(r_lavaalpha);
  Cvar_RegisterVariable(r_slimealpha);
  Cvar_RegisterVariable(r_telealpha);
  Cvar_RegisterVariable(r_enhancedmodels);
  Cvar_RegisterVariable(external_vis);
  Cvar_RegisterVariable(external_ents);
}

/** Returns cached alias/sprite payload for `mod`, loading it on demand (`Mod_Extradata`). */
export function Mod_Extradata(
  mod: model_t,
): NonNullable<ModelCacheData> {
  return defaultModelCache.extraData(mod);
}

/** Walks `model`'s BSP tree to return the leaf containing point `p` (`Mod_PointInLeaf`). */
export function Mod_PointInLeaf(
  p: ArrayLike<number>,
  model: model_t | null,
): mleaf_t {
  return defaultModelCache.pointInLeaf(p, model);
}

/** Marks non-alias models for reload and disposes their GPU textures (`Mod_ClearAll`). */
export function Mod_ClearAll(): void {
  defaultModelCache.clearAll();
}

/** Ensures a slot exists for `name` and touches its cached alias data if loaded (`Mod_TouchModel`). */
export function Mod_TouchModel(name: string): void {
  defaultModelCache.touchModel(name);
}

/** Loads a model into the cache, throwing on missing/truncated data when `crash` is `true` (`Mod_LoadModel`). */
export function Mod_LoadModel(mod: model_t, crash: true): model_t;
/** Loads a model into the cache, returning `null` when missing/truncated and `crash` is `false` (`Mod_LoadModel`). */
export function Mod_LoadModel(mod: model_t, crash: boolean): model_t | null;
export function Mod_LoadModel(mod: model_t, crash: boolean): model_t | null {
  return defaultModelCache.loadModel(mod, crash);
}

/** Finds and loads a model by virtual path, throwing when `crash` is `true` (`Mod_ForName`). */
export function Mod_ForName(name: string, crash: true): model_t;
/** Finds and loads a model by virtual path, returning `null` when absent and `crash` is `false` (`Mod_ForName`). */
export function Mod_ForName(name: string, crash: boolean): model_t | null;
export function Mod_ForName(name: string, crash: boolean): model_t | null {
  return defaultModelCache.forName(name, crash);
}

/** Prints every active model slot and its cache status to the console (`Mod_Print`). */
export function Mod_Print(): void {
  defaultModelCache.print();
}

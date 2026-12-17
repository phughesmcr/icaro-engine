/**
 * Thin C-API facade for the Quake model cache (`modInit`, `modClearAll`,
 * `modLoadModel`, `modForName`, `modExtradata`, `modPointInLeaf`,
 * `modTouchModel`, `modPrint`, `rInitTextures`, `modRegisterUploader`),
 * delegating to `defaultModelCache` (`known.ts`) and wiring the brush,
 * alias, and sprite loaders.
 *
 * Origin: WinQuake/gl_model.c; WinQuake/gl_rmisc.c; QuakeSpasm Quake/gl_texmgr.c
 *
 * @module
 */

import type { ModelLoaders } from "./cache.ts";
import { gl_texture_anisotropy } from "../../platform/vid_state.ts";
import { r_lavaalpha, r_slimealpha, r_telealpha } from "./types.ts";
import type { Model, ModelCacheData, Texture } from "./types.ts";
import { comLoadFile, comTakeFile } from "../../fs/game_files.ts";
import { cvarRegisterVariable } from "../../console/cvar.ts";
import { modLoadBrushModel } from "./brush.ts";
import { external_ents, external_vis } from "./bsp_external.ts";
import { mod_ignorelmscale } from "./bsp_lightscale.ts";
import { modLoadAliasModel, r_enhancedmodels } from "./alias.ts";
import { modLoadSpriteModel } from "./sprite.ts";
import { modLoadIQMModel } from "./iqm.ts";
import type { ModelUploader } from "../../platform/ports/view_port.ts";
import { defaultModelCache } from "./known.ts";

// Wire the format loaders onto defaultModelCache once load.ts loads.
/** The file reader and format decoders the model cache loads through. */
export const modLoaders: ModelLoaders = {
  // a map's bytes are the cache's to free; the other formats keep views
  loadFile: (name) =>
    name.endsWith(".bsp") ? comTakeFile(name) : comLoadFile(name),
  loadAlias: modLoadAliasModel,
  loadIQM: modLoadIQMModel,
  loadSprite: modLoadSpriteModel,
  loadBrush: modLoadBrushModel,
};

/**
 * Registers the renderer's GPU upload and mesh-building calls with the model
 * loader (`Renderer.init`). Passing `null` resets to pure CPU mode.
 */
export function modRegisterUploader(uploader: ModelUploader | null): void {
  defaultModelCache.registerUploader(uploader);
}

/**
 * Creates or returns the checkerboard fallback `Texture`,
 * attaching its GPU texture via the bound uploader when present.
 * @see WinQuake/gl_rmisc.c R_InitTextures
 */
export function rInitTextures(): Texture {
  return defaultModelCache.initFallbackTexture();
}

/**
 * Initializes the model cache and registers model-related cvars.
 * @see WinQuake/gl_model.c Mod_Init
 */
export function modInit(): void {
  defaultModelCache.init();
  cvarRegisterVariable(gl_texture_anisotropy);
  cvarRegisterVariable(r_lavaalpha);
  cvarRegisterVariable(r_slimealpha);
  cvarRegisterVariable(r_telealpha);
  cvarRegisterVariable(r_enhancedmodels);
  cvarRegisterVariable(external_vis);
  cvarRegisterVariable(external_ents);
  cvarRegisterVariable(mod_ignorelmscale);
}

/**
 * Returns cached alias/sprite payload for `mod`, loading it on demand.
 * @see WinQuake/gl_model.c Mod_Extradata
 */
export function modExtradata(
  mod: Model,
): NonNullable<ModelCacheData> {
  return defaultModelCache.extraData(mod);
}

/**
 * Walks `model`'s BSP tree to return the number of the leaf containing `p`.
 * @see WinQuake/gl_model.c Mod_PointInLeaf
 */
export function modPointInLeaf(
  p: ArrayLike<number>,
  model: Model | null,
): number {
  return defaultModelCache.pointInLeaf(p, model);
}

/** The contents of the leaf `modPointInLeaf` finds (`CONTENTS_*`). */
export function modPointContents(p: ArrayLike<number>, model: Model): number {
  return model.leafs!.contents[modPointInLeaf(p, model)]; // it has the leaf
}

/**
 * Marks non-alias models for reload and disposes their GPU textures.
 * @see WinQuake/gl_model.c Mod_ClearAll
 */
export function modClearAll(): void {
  defaultModelCache.clearAll();
}

/**
 * Ensures a slot exists for `name` and touches its cached alias data if loaded.
 * @see WinQuake/gl_model.c Mod_TouchModel
 */
export function modTouchModel(name: string): void {
  defaultModelCache.touchModel(name);
}

/**
 * Loads a model into the cache, throwing on missing/truncated data when `crash` is `true`.
 * @see WinQuake/gl_model.c Mod_LoadModel
 */
export function modLoadModel(mod: Model, crash: true): Model;
/** Loads a model into the cache, returning `null` when missing/truncated and `crash` is `false` (`modLoadModel`). */
export function modLoadModel(mod: Model, crash: boolean): Model | null;
export function modLoadModel(mod: Model, crash: boolean): Model | null {
  return defaultModelCache.loadModel(mod, crash);
}

/**
 * Finds and loads a model by virtual path, throwing when `crash` is `true`.
 * @see WinQuake/gl_model.c Mod_ForName
 */
export function modForName(name: string, crash: true): Model;
/** Finds and loads a model by virtual path, returning `null` when absent and `crash` is `false` (`modForName`). */
export function modForName(name: string, crash: boolean): Model | null;
export function modForName(name: string, crash: boolean): Model | null {
  return defaultModelCache.forName(name, crash);
}

/**
 * Prints every active model slot and its cache status to the console.
 * @see WinQuake/gl_model.c Mod_Print
 */
export function modPrint(): void {
  defaultModelCache.print();
}

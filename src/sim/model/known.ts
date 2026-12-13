/**
 * Shared thin facade owning `defaultModelCache` and exposing the known-model
 * table (`modKnown`, `modFindName`), PVS helpers (`modAllocVisBuffers`,
 * `modDecompressVis`, `modLeafPVS`), renderer uploader hooks, client-asset
 * flag, and `readString` to the per-format model loaders without cycling
 * through `model.ts`.
 *
 * Origin: WinQuake/gl_model.c; QuakeSpasm Quake/gl_model.c; Ironwail Quake/gl_model.c
 *
 * @module
 */

import type { AliasHdr, MLeaf, Model, MSurface, Texture } from "./types.ts";
import type { GpuTexture } from "../../platform/ports/render_port.ts";
import { sysError } from "../../platform/sys.ts";
import { comHostError } from "../../net/sizebuf.ts";
import { conPrintf } from "../../console/print.ts";
import { modelState } from "./model_state.ts";
import { ModelCache } from "./cache.ts";

/** Default engine-wide `ModelCache` instance backed by `modelState`. */
export const defaultModelCache: ModelCache = new ModelCache({
  state: modelState,
  printf: conPrintf,
  sysError,
  hostError: comHostError,
});

/**
 * Known-model slot array owned by `defaultModelCache` (`mod_known` in `gl_model.c`).
 * @see WinQuake/gl_model.c mod_known
 */
export const modKnown: Model[] = defaultModelCache.known;

/**
 * Sets whether client-only assets (external textures/skins, MD5 replacements,
 * `.lit` files) are loaded; dedicated and headless hosts set this `false`
 * before `hostInit`.
 */
export function modSetLoadClientAssets(load: boolean): void {
  defaultModelCache.setLoadClientAssets(load);
}

/** Returns whether client-only assets are currently enabled for loading. */
export function modLoadClientAssets(): boolean {
  return defaultModelCache.loadClientAssets;
}

/** Whether a renderer will draw what loads: build draw data (was `!isDedicated`). */
export function modHasUploader(): boolean {
  return defaultModelCache.hasUploader();
}

/** Delegates to the registered renderer's `glLoadTexture`, or `null` on CPU-only. */
export function glLoadTexture(
  name: string,
  width: number,
  height: number,
  data: Uint8Array,
  mipmap: boolean,
  alpha: boolean,
  splitFullbright: boolean,
  keepBase = false,
  fence = false,
): GpuTexture | null {
  return defaultModelCache.loadTexture(
    name,
    width,
    height,
    data,
    mipmap,
    alpha,
    splitFullbright,
    keepBase,
    fence,
  );
}

/** Delegates to the registered renderer's `glCheckAnisotropy`. */
export function glCheckAnisotropy(maxAnisotropy: number): void {
  defaultModelCache.checkAnisotropy(maxAnisotropy);
}

/** Delegates to the registered renderer's `loadExternalTexture` hook. */
export function modLoadExternalTextureHook(
  texture: GpuTexture | null,
  base: string,
  glow: string | null,
  mask: boolean,
): void {
  defaultModelCache.loadExternalTexture(texture, base, glow, mask);
}

/** Delegates to the registered renderer's `loadSpriteRGBA`, or `null` on CPU-only. */
export function glLoadSpriteRGBA(
  name: string,
  width: number,
  height: number,
  data: Uint8Array,
): GpuTexture | null {
  return defaultModelCache.loadSpriteRGBA(name, width, height, data);
}

/** Delegates to the registered renderer's `loadExternalSkin` hook. */
export function modLoadExternalSkinHook(
  texture: GpuTexture | null,
  name: string,
): void {
  defaultModelCache.loadExternalSkin(texture, name);
}

/** Delegates to the registered renderer's `subdivideSurface` hook. */
export function modSubdivideSurfaceHook(s: MSurface): void {
  defaultModelCache.subdivideSurface(s);
}

/** Delegates to the registered renderer's `polyForUnlitSurface` hook. */
export function modPolyForUnlitSurfaceHook(s: MSurface): void {
  defaultModelCache.polyForUnlitSurface(s);
}

/** Delegates to the registered renderer's `makeAliasModelDisplayLists` hook. */
export function modMakeAliasModelDisplayListsHook(
  mod: Model,
  hdr: AliasHdr,
): void {
  defaultModelCache.makeAliasModelDisplayLists(mod, hdr);
}

/**
 * Delegates to the registered renderer's `loadSkelModel` hook: the skin and
 * the culling sphere of a skeletal model (an IQM) whose header is built.
 */
export function modLoadSkelModelHook(mod: Model, hdr: AliasHdr): void {
  defaultModelCache.loadSkelModel(mod, hdr);
}

/** Delegates to the registered renderer's `loadMD5MeshModel` hook. */
export function modLoadMD5MeshModelHook(
  mod: Model,
  meshText: string,
  animText: string | null,
): AliasHdr | null {
  return defaultModelCache.loadMD5MeshModel(mod, meshText, animText);
}

/** Delegates to the registered renderer's `initSky` hook. */
export function modInitSkyHook(tx: Texture): void {
  defaultModelCache.initSky(tx);
}

/** Returns the registered renderer's `r_novis` value, or `0` without an uploader. */
export function modGetNoVis(): number {
  return defaultModelCache.getNoVis();
}

/** Returns the registered renderer's fullbright palette start index, or `0` without an uploader. */
export function modGetFullbright(): number {
  return defaultModelCache.getFullbright();
}

/** Returns the registered renderer's `r_nolerp_list` string, or `""` without an uploader. */
export function modGetNoLerpList(): string {
  return defaultModelCache.getNoLerpList();
}

/** Returns the registered renderer's `r_noshadow_list` string, or `""` without an uploader. */
export function modGetNoShadowList(): string {
  return defaultModelCache.getNoShadowList();
}

/**
 * Grows `defaultModelCache`'s `mod_novis` and `decompressed` PVS buffers to
 * hold one row for `numleafs` leafs (`modAllocVisBuffers`).
 */
export function modAllocVisBuffers(numleafs: number): void {
  defaultModelCache.allocVisBuffers(numleafs);
}

/**
 * Decompresses an RLE PVS row into `defaultModelCache`'s reusable buffer
 * . `numleafs` defaults to `model.numleafs`.
 * @see WinQuake/gl_model.c Mod_DecompressVis
 */
export function modDecompressVis(
  inVis: Uint8Array | null,
  inOffset: number,
  model: Model,
  numleafs: number = model.numleafs,
): Uint8Array {
  return defaultModelCache.decompressVis(inVis, inOffset, model, numleafs);
}

/**
 * Returns the decompressed PVS row for `leaf` in `model`.
 * @see WinQuake/gl_model.c Mod_LeafPVS
 */
export function modLeafPVS(leaf: MLeaf, model: Model): Uint8Array {
  return defaultModelCache.leafPVS(leaf, model);
}

/**
 * Finds or allocates a `Model` slot by name in `defaultModelCache`.
 * @see WinQuake/gl_model.c Mod_FindName
 */
export function modFindName(name: string): Model {
  return defaultModelCache.findName(name);
}

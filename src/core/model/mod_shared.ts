/**
 * Shared thin facade owning `defaultModelCache` and exposing the known-model
 * table (`mod_known`, `Mod_FindName`), PVS helpers (`Mod_AllocVisBuffers`,
 * `Mod_DecompressVis`, `Mod_LeafPVS`), renderer uploader hooks, client-asset
 * flag, and `readString` to the per-format model loaders without cycling
 * through `model.ts`.
 *
 * Origin: WinQuake/gl_model.c; QuakeSpasm Quake/gl_model.c; Ironwail Quake/gl_model.c
 *
 * @module
 */

import type {
  aliashdr_t,
  mleaf_t,
  model_t,
  msurface_t,
  texture_t,
} from "./mod_types.ts";
import type { GpuTexture } from "../draw/render_port.ts";
import { Sys_Error } from "../../platform/sys.ts";
import { COM_HostError, Con_Printf } from "../common/common.ts";
import { model_state } from "./model_state.ts";
import { ModelCache } from "./model_cache.ts";

/** Default engine-wide `ModelCache` instance backed by `model_state`. */
export const defaultModelCache: ModelCache = new ModelCache({
  state: model_state,
  printf: Con_Printf,
  sysError: Sys_Error,
  hostError: COM_HostError,
});

/** Known-model slot array owned by `defaultModelCache` (`mod_known` in `gl_model.c`). */
export const mod_known: model_t[] = defaultModelCache.known;

/**
 * Sets whether client-only assets (external textures/skins, MD5 replacements,
 * `.lit` files) are loaded; dedicated and headless hosts set this `false`
 * before `Host_Init`.
 */
export function Mod_SetLoadClientAssets(load: boolean): void {
  defaultModelCache.setLoadClientAssets(load);
}

/** Returns whether client-only assets are currently enabled for loading. */
export function Mod_LoadClientAssets(): boolean {
  return defaultModelCache.loadClientAssets;
}

/** Whether a renderer will draw what loads: build draw data (was `!isDedicated`). */
export function Mod_HasUploader(): boolean {
  return defaultModelCache.hasUploader();
}

/** Delegates to the registered renderer's `GL_LoadTexture`, or `null` on CPU-only. */
export function GL_LoadTexture(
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

/** Delegates to the registered renderer's `GL_CheckAnisotropy`. */
export function GL_CheckAnisotropy(maxAnisotropy: number): void {
  defaultModelCache.checkAnisotropy(maxAnisotropy);
}

/** Delegates to the registered renderer's `loadExternalTexture` hook. */
export function Mod_LoadExternalTextureHook(
  texture: GpuTexture | null,
  base: string,
  glow: string | null,
  mask: boolean,
): void {
  defaultModelCache.loadExternalTexture(texture, base, glow, mask);
}

/** Delegates to the registered renderer's `loadSpriteRGBA`, or `null` on CPU-only. */
export function GL_LoadSpriteRGBA(
  name: string,
  width: number,
  height: number,
  data: Uint8Array,
): GpuTexture | null {
  return defaultModelCache.loadSpriteRGBA(name, width, height, data);
}

/** Delegates to the registered renderer's `loadExternalSkin` hook. */
export function Mod_LoadExternalSkinHook(
  texture: GpuTexture | null,
  name: string,
): void {
  defaultModelCache.loadExternalSkin(texture, name);
}

/** Delegates to the registered renderer's `subdivideSurface` hook. */
export function Mod_SubdivideSurfaceHook(s: msurface_t): void {
  defaultModelCache.subdivideSurface(s);
}

/** Delegates to the registered renderer's `makeAliasModelDisplayLists` hook. */
export function Mod_MakeAliasModelDisplayListsHook(
  mod: model_t,
  hdr: aliashdr_t,
): void {
  defaultModelCache.makeAliasModelDisplayLists(mod, hdr);
}

/** Delegates to the registered renderer's `loadMD5MeshModel` hook. */
export function Mod_LoadMD5MeshModelHook(
  mod: model_t,
  meshText: string,
  animText: string | null,
): aliashdr_t | null {
  return defaultModelCache.loadMD5MeshModel(mod, meshText, animText);
}

/** Delegates to the registered renderer's `initSky` hook. */
export function Mod_InitSkyHook(tx: texture_t): void {
  defaultModelCache.initSky(tx);
}

/** Returns the registered renderer's `r_novis` value, or `0` without an uploader. */
export function Mod_GetNoVis(): number {
  return defaultModelCache.getNoVis();
}

/** Returns the registered renderer's fullbright palette start index, or `0` without an uploader. */
export function Mod_GetFullbright(): number {
  return defaultModelCache.getFullbright();
}

/** Returns the registered renderer's `r_nolerp_list` string, or `""` without an uploader. */
export function Mod_GetNoLerpList(): string {
  return defaultModelCache.getNoLerpList();
}

/** Fills `defaultModelCache`'s all-visible PVS fallback buffer (`Mod_Init`'s memset of `mod_novis`). */
export function Mod_InitNoVis(): void {
  defaultModelCache.initNoVis();
}

/**
 * Grows `defaultModelCache`'s `mod_novis` and `decompressed` PVS buffers to
 * hold one row for `numleafs` leafs (`Mod_AllocVisBuffers`).
 */
export function Mod_AllocVisBuffers(numleafs: number): void {
  defaultModelCache.allocVisBuffers(numleafs);
}

/**
 * Decompresses an RLE PVS row into `defaultModelCache`'s reusable buffer
 * (`Mod_DecompressVis`). `numleafs` defaults to `model.numleafs`.
 */
export function Mod_DecompressVis(
  inVis: Uint8Array | null,
  inOffset: number,
  model: model_t,
  numleafs: number = model.numleafs,
): Uint8Array {
  return defaultModelCache.decompressVis(inVis, inOffset, model, numleafs);
}

/** Returns the decompressed PVS row for `leaf` in `model` (`Mod_LeafPVS`). */
export function Mod_LeafPVS(leaf: mleaf_t, model: model_t): Uint8Array {
  return defaultModelCache.leafPVS(leaf, model);
}

/** Finds or allocates a `model_t` slot by name in `defaultModelCache` (`Mod_FindName`). */
export function Mod_FindName(name: string): model_t {
  return defaultModelCache.findName(name);
}

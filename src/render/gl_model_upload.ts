// Origin: WinQuake/gl_model.c; WinQuake/gl_draw.c; QuakeSpasm Quake/gl_model.c; QuakeSpasm Quake/gl_texmgr.c; QuakeSpasm Quake/gl_sky.c; Ironwail Quake/gl_model.c; Ironwail Quake/gl_texmgr.c; Ironwail Quake/gl_sky.c; Quakespasm-Spiked Quake/gl_model.c; WinQuake/gl_warp.c
// glLoadTexture, R_InitTextures, TexMgr_AlphaEdgeFix,
// gl_texture_anisotropy and Sky_LoadTexture (via rInitSky).
// The renderer side of model loading, split out of the model code
// (model.ts) so the loaders (mod_brush.ts, mod_alias.ts, mod_sprite.ts) don't import three:
// Three.js textures, the sky layers, warp polygons (gl_warp.ts), alias
// display lists (gl_mesh.ts) and MD5 meshes (gl_md5.ts).

import { BSPVERSION_QUAKE64 } from "../core/model/bspfile.ts";
import * as THREE from "three";
import {
  gl_texture_anisotropy,
  Mod_RegisterUploader,
} from "../core/model/model.ts";
import { d_8to24table, vid, vid_state } from "../platform/vid_state.ts";
import { cvarRegisterVariable, cvarSetValue } from "../core/console/cvar.ts";
import {
  glSubdivideSurface as GL_SubdivideSurface_warp,
  glWarpSetLoadmodel,
  rInitSky as R_InitSky_warp,
} from "./gl_warp.ts";
import {
  glMakeAliasModelDisplayLists as GL_MakeAliasModelDisplayLists_mesh,
} from "./gl_mesh.ts";
import { modLoadMD5MeshModel as Mod_LoadMD5MeshModel_md5 } from "./gl_md5.ts";
import { r_nolerp_list } from "../core/draw/render.ts";
import { conPrintf } from "../core/common/common.ts";
import {
  Image_FindExternal,
  Image_LoadExternal,
  TexMgr_AlphaEdgeFix,
} from "../core/draw/image.ts";
import {
  _allGameTextures,
  gl_subdivide_size,
  glRegisterTexture,
  glResampleTexture8,
  glScaledTextureSize,
  glSetTextureFilter,
  glUnregisterTexture,
  r_novis,
} from "./glquake.ts";
import { model_state } from "../core/model/model_state.ts";
import type {
  aliashdr_t,
  model_t,
  msurface_t,
  texture_t,
} from "../core/model/mod_types.ts";
import type { GpuTexture, ModelUploader } from "../core/draw/render_port.ts";
import type { QuakeTexture } from "./glquake.ts";

/**
 * Mints core's GpuTexture handle (a brand with no runtime form) from a
 * three.js texture; the one cast the uploader needs.
 */
function _asQuakeTexture(texture: THREE.Texture): QuakeTexture {
  return texture as QuakeTexture;
}

// GL_LoadTexture: 8-bit paletted pixels -> THREE.DataTexture. Unlike GLQuake it
// doesn't dedupe by name: textures are owned per model and disposed in
// Mod_ClearAll; `name` only labels them for GPU debuggers.
// gl_picmip and gl_max_size shrink the upload as GL_Upload32 does; like
// GLQuake they take effect on the next map load. Texture coordinates are
// normalised by the miptex size, not the upload size, so they are unaffected.
// splitFullbright puts the fullbright pixels (palette 224-255) in a second
// texture, texture._fullbright. keepBase leaves them in the base texture too
// (alias skins: the fullbright texture's alpha is the mask the alias shader
// mixes by); without it they are blacked out of the base (world textures,
// drawn with the fullbright texture as an emissive map).
// fence marks a world cutout ('{') texture, passed with alpha set (Ironwail's
// TEXPREF_ALPHA): index 255 is transparent, TexMgr_AlphaEdgeFix recolours
// those texels, and texture._cutout tells gl_world_meshes.ts to alpha-test it. As in
// TexMgr_LoadImage8's "detect false alpha cases", a fence texture with no
// index 255 texel loads opaque.

/** @see WinQuake/gl_draw.c GL_LoadTexture */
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
): QuakeTexture {
  const loadmodel = model_state.loadmodel;
  const scaled = glScaledTextureSize(width, height);
  if (scaled.width !== width || scaled.height !== height) {
    data = glResampleTexture8(
      data,
      width,
      height,
      scaled.width,
      scaled.height,
    );
    width = scaled.width;
    height = scaled.height;
  }

  // Convert 8-bit palette-indexed pixels to RGBA and create a THREE.DataTexture
  const rgba = new Uint8Array(width * height * 4);
  const fullbrightStart = vid.fullbright; // palette index 224+
  let hasFullbright = false;
  let hasTransparent = false;
  let fullbrightTexture: QuakeTexture | null = null;

  for (let i = 0; i < width * height; i++) {
    const palIdx = data[i];

    // gl_draw.c GL_Upload8 copies d_8to24table[ p ] for every texel; the
    // table's entry 255 has alpha 0 (VID_SetPalette), so a transparent
    // texel (MF_HOLEY skins, sprites) keeps the palette RGB for the filter
    // and mipmaps to blend, not black. Fence textures replace it below
    // (TexMgr_AlphaEdgeFix).
    const color = d_8to24table[palIdx];
    rgba[i * 4] = color & 0xff;
    rgba[i * 4 + 1] = (color >> 8) & 0xff;
    rgba[i * 4 + 2] = (color >> 16) & 0xff;

    if (alpha && palIdx === 255) {
      rgba[i * 4 + 3] = 0;
      hasTransparent = true;
    } else {
      rgba[i * 4 + 3] = 255;
      if (palIdx >= fullbrightStart) hasFullbright = true;
    }
  }

  // If texture has fullbright pixels (palette 224-255), create a separate
  // fullbright texture for use as emissiveMap. Fullbright pixels should render
  // at full intensity regardless of lighting (e.g. glowing buttons, lava).
  // Set fullbright pixels to BLACK in the base texture so they don't get
  // darkened by the lightmap, and put them in the fullbright texture instead.
  if (hasFullbright === true && splitFullbright === true) {
    const fbRgba = new Uint8Array(width * height * 4);

    for (let i = 0; i < width * height; i++) {
      const palIdx = data[i];

      if (palIdx >= fullbrightStart && !(alpha && palIdx === 255)) {
        // Copy to fullbright texture
        fbRgba[i * 4] = rgba[i * 4];
        fbRgba[i * 4 + 1] = rgba[i * 4 + 1];
        fbRgba[i * 4 + 2] = rgba[i * 4 + 2];
        fbRgba[i * 4 + 3] = 255;

        // Black out in base texture
        if (keepBase === false) {
          rgba[i * 4] = 0;
          rgba[i * 4 + 1] = 0;
          rgba[i * 4 + 2] = 0;
        }
      } else if (
        (fence === true || keepBase === false) && !(alpha && palIdx === 255)
      ) {
        // A world layer is opaque black elsewhere: its alpha 1 tells the
        // shader the base was blacked out (gl_materials.ts _worldTexel). A
        // fence's is Ironwail's d_8to24table_fbright_fence, which
        // TexMgr_AlphaEdgeFix averages in. A skin's alpha is its mask.
        fbRgba[i * 4 + 3] = 255;
      }
    }

    if (fence === true && hasTransparent === true) {
      TexMgr_AlphaEdgeFix(fbRgba, width, height);
    }

    fullbrightTexture = _asQuakeTexture(
      new THREE.DataTexture(fbRgba, width, height, THREE.RGBAFormat),
    );
    fullbrightTexture.name = name + ":fullbright";
    glSetTextureFilter(fullbrightTexture, mipmap);
    fullbrightTexture.wrapS = THREE.RepeatWrapping;
    fullbrightTexture.wrapT = THREE.RepeatWrapping;
    fullbrightTexture.generateMipmaps = mipmap;
    if (mipmap) fullbrightTexture.anisotropy = glTextureAnisotropy();
    fullbrightTexture.colorSpace = THREE.SRGBColorSpace;
    fullbrightTexture.needsUpdate = true;
    glRegisterTexture(fullbrightTexture);
    if (loadmodel != null) loadmodel._threeTextures.add(fullbrightTexture);
  }

  // Ironwail runs it on the 32-bit base level only (after the fullbright
  // black-out: the NOBRIGHT fence palette); its mipmaps are plain 2x2 RGBA
  // averages, as WebGL's generateMipmap makes.
  if (fence === true && hasTransparent === true) {
    TexMgr_AlphaEdgeFix(rgba, width, height);
  }

  const texture = _asQuakeTexture(
    new THREE.DataTexture(rgba, width, height, THREE.RGBAFormat),
  );
  texture.name = name;
  if (fence === true && hasTransparent === true) texture._cutout = true;
  // gl_draw.c GL_Upload32: filters from gl_texturemode
  glSetTextureFilter(texture, mipmap);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.generateMipmaps = mipmap;
  if (mipmap) texture.anisotropy = glTextureAnisotropy();
  texture.colorSpace = THREE.SRGBColorSpace;
  // Note: flipY defaults to false for DataTexture, which is correct for Quake
  // Quake's UV T=0 at top + texture row 0 at V=0 means no flip is needed
  texture.needsUpdate = true;

  // Attach fullbright texture if one was created
  if (fullbrightTexture != null) {
    texture._fullbright = fullbrightTexture;
  }

  // Register for filter updates when setting changes
  glRegisterTexture(texture);
  if (loadmodel != null) loadmodel._threeTextures.add(texture);

  return texture;
}

/** @see WinQuake/gl_warp.c GL_SubdivideSurface */
export function glSubdivideSurface(s: msurface_t): void {
  glWarpSetLoadmodel(model_state.loadmodel);
  GL_SubdivideSurface_warp(s);
}

export function glMakeAliasModelDisplayLists(
  mod: model_t,
  hdr: aliashdr_t,
): void {
  GL_MakeAliasModelDisplayLists_mesh(mod, hdr);
}

// gl_md5.ts parses the rerelease's MD5 replacement and builds its GPU data
export function modLoadMD5MeshModel(
  mod: model_t,
  meshText: string,
  animText: string | null,
): aliashdr_t | null {
  return Mod_LoadMD5MeshModel_md5(mod, meshText, animText);
}

/** @see WinQuake/gl_warp.c R_InitSky */
export function rInitSky(tx: texture_t): void {
  const loadmodel = model_state.loadmodel;
  // QuakeSpasm Sky_LoadTexture: the solid layer is the right half and the
  // alpha layer the left half, at whatever size the texture is (id assumed
  // 256x128). gl_warp.ts rInitSky warns for other sizes and returns null
  // when the texture is too small to split (width < 2 or height < 1).
  // tx.pixels starts at the mip level 0 data, so the offset is 0.
  const mt = {
    // Mod_LoadTextures sets pixels for every texture it loads
    data: tx.pixels!,
    offsets: [0],
    width: tx.width,
    height: tx.height,
    name: tx.name,
    // QuakeSpasm Mod_LoadTextures: Sky_LoadTextureQ64 for a Quake 64 map
    quake64: loadmodel !== null && loadmodel.bspversion === BSPVERSION_QUAKE64,
  };
  const result = R_InitSky_warp(mt, d_8to24table);
  if (result === null) {
    return; // as QuakeSpasm: no sky (Mod_ClearAll already cleared the last map's)
  }

  const solidTexture = _asQuakeTexture(result.solidTexture);
  const alphaTexture = _asQuakeTexture(result.alphaTexture);
  if (loadmodel != null) {
    loadmodel._threeTextures.add(solidTexture);
    loadmodel._threeTextures.add(alphaTexture);
  }
  model_state.solidskytexture = solidTexture;
  model_state.alphaskytexture = alphaTexture;
}

/** ModelUploader.unregisterTexture: core hands back the handle it was given. */
function glUnregisterGpuTexture(texture: GpuTexture): void {
  glUnregisterTexture(texture);
}

// gl_texture_anisotropy
//
// Deliberate deviation, from QuakeSpasm (gl_texmgr.c): anisotropic filtering
// for mipmapped textures. The default, 1, is off, as in GLQuake. QS clamps the
// cvar to [1, the driver's maximum] in a callback (TexMgr_Anisotropy_f) and
// re-filters every mipmapped texture; this port's cvars have no callbacks,
// so glCheckAnisotropy does it when the value changes (gl_rsurf.ts
// rDrawWorld calls it each frame). Three.js only applies anisotropy to
// textures whose min filter is *_MIPMAP_LINEAR and mag filter isn't
// GL_NEAREST, so it shows only with such a gl_texturemode.

let _appliedAnisotropy = 1;

function glMaxAnisotropy(): number {
  if (vid_state.renderer === null) return 1;
  if (typeof vid_state.renderer.getMaxAnisotropy === "function") {
    return Math.max(vid_state.renderer.getMaxAnisotropy(), 1);
  }
  if (
    vid_state.renderer.capabilities != null &&
    typeof vid_state.renderer.capabilities.getMaxAnisotropy === "function"
  ) {
    return Math.max(vid_state.renderer.capabilities.getMaxAnisotropy(), 1);
  }
  return 1;
}

function glTextureAnisotropy(maxAnisotropy = glMaxAnisotropy()): number {
  return Math.min(Math.max(gl_texture_anisotropy.value, 1), maxAnisotropy);
}

// TexMgr_Anisotropy_f. maxAnisotropy is the driver limit; tests pass it in.
export function glCheckAnisotropy(maxAnisotropy = glMaxAnisotropy()): void {
  if (gl_texture_anisotropy.value === _appliedAnisotropy) {
    return;
  }

  if (gl_texture_anisotropy.value < 1) {
    cvarSetValue("gl_texture_anisotropy", 1);
  } else if (gl_texture_anisotropy.value > maxAnisotropy) {
    cvarSetValue("gl_texture_anisotropy", maxAnisotropy);
  }

  _appliedAnisotropy = gl_texture_anisotropy.value;
  const anisotropy = glTextureAnisotropy(maxAnisotropy);
  for (const texture of _allGameTextures) {
    if (
      texture !== null && texture.generateMipmaps === true &&
      texture.anisotropy !== anisotropy
    ) {
      texture.anisotropy = anisotropy;
      texture.needsUpdate = true;
    }
  }
}

// External textures: QuakeSpasm gl_model.c Mod_LoadTextures loads the found
// image with TexMgr_LoadImage in place of the 8-bit one, and its _glow or
// _luma image as the fullbright layer (tx->fullbright). mod_brush.ts chooses
// the files for world textures, mod_alias.ts for skins (QSS naming).

// The installs still running (glWaitExternalTextures)
const pendingExternal = new Set<Promise<void>>();

// The fullbright layer's pixel for "no fullbrights": black, with alpha 0 (an
// alias skin's mask; a world texture's glow is never added to its base)
const NO_GLOW = new Uint8Array([0, 0, 0, 0]);

/**
 * Replaces texture, made by glLoadTexture from the 8-bit pixels, with the
 * image file base (Image_FindExternal), and its fullbright layer with the
 * image file glow (base's _glow or _luma, or null). mask is true for an alias
 * skin, whose fullbright layer is a mask (glGlowMask).
 *
 * Deliberate deviations from QuakeSpasm:
 * - The images are fetched and decoded after the load (pak.ts defers image
 *   files, and the browser decodes png and jpg only asynchronously), so the
 *   8-bit texture shows until they arrive. They are then written into the same
 *   texture objects, so the materials already made with them need no change.
 * - A glow image on a texture with no fullbright pixels gets a blank
 *   fullbright layer now, for the same reason.
 * - gl_picmip and gl_max_size don't shrink the images.
 */
export function glLoadExternalTexture(
  texture: QuakeTexture,
  base: string,
  glow: string | null,
  mask: boolean,
): void {
  const mod = model_state.loadmodel;
  if (glow !== null && texture._fullbright === undefined) {
    const fullbright = _asQuakeTexture(
      new THREE.DataTexture(
        NO_GLOW,
        1,
        1,
        THREE.RGBAFormat,
      ),
    );
    fullbright.name = texture.name + ":fullbright";
    glSetTextureFilter(fullbright, true);
    fullbright.wrapS = THREE.RepeatWrapping;
    fullbright.wrapT = THREE.RepeatWrapping;
    fullbright.generateMipmaps = true;
    fullbright.anisotropy = glTextureAnisotropy();
    fullbright.colorSpace = THREE.SRGBColorSpace;
    fullbright.needsUpdate = true;
    glRegisterTexture(fullbright);
    if (mod != null) mod._threeTextures.add(fullbright);
    texture._fullbright = fullbright;
  }

  const install = glInstallExternalTexture(mod, texture, base, glow, mask);
  pendingExternal.add(install);
  install.finally(() => pendingExternal.delete(install));
}

/**
 * External alias skins, which QuakeSpasm and Ironwail don't have for .mdl:
 * QSS gl_model.c Mod_LoadAllSkins' DarkPlaces naming, name being
 * <model>_<skinnum> (progs/player.mdl_0), with name_glow, else name_luma, as
 * the fullbright layer. As in QSS, only single skins are looked for, not skin
 * groups. Not ported: QSS's gl_load24bit cvar (default 1), and the _pants and
 * _shirt layers. rTranslatePlayerSkin builds a coloured player's skin from
 * the 8-bit texels, so that keeps the original skin.
 */
export function glLoadExternalSkin(texture: QuakeTexture, name: string): void {
  const base = Image_FindExternal(name);
  if (base === null) {
    return;
  }

  let glow = Image_FindExternal(name + "_glow");
  if (glow === null) {
    glow = Image_FindExternal(name + "_luma");
  }

  glLoadExternalTexture(texture, base, glow, true);
}

/** Resolves when every external texture asked for so far is in place. */
export async function glWaitExternalTextures(): Promise<void> {
  while (pendingExternal.size > 0) {
    await Promise.all(pendingExternal);
  }
}

async function glInstallExternalTexture(
  mod: model_t | null,
  texture: QuakeTexture,
  base: string,
  glow: string | null,
  mask: boolean,
): Promise<void> {
  try {
    const images = await Promise.all([
      Image_LoadExternal(base),
      glow !== null ? Image_LoadExternal(glow) : null,
    ]);
    const image = images[0];
    const glowImage = images[1];

    // Mod_ClearAll freed the model while the images were fetched
    if (mod != null && mod._threeTextures.has(texture) === false) {
      return;
    }
    if (image === null) {
      conPrintf("Couldn't load " + base + "\n");
      return;
    }

    glSetTextureImage(texture, image.data, image.width, image.height);

    // QuakeSpasm: an external image's fullbright layer is its glow image or
    // none; the 8-bit pixels' fullbrights don't apply to it
    const fullbright = texture._fullbright;
    if (fullbright === undefined || fullbright === null) {
      return;
    }
    if (glowImage !== null) {
      glSetTextureImage(
        fullbright,
        mask === true ? glGlowMask(glowImage.data) : _worldGlow(glowImage.data),
        glowImage.width,
        glowImage.height,
      );
    } else {
      glSetTextureImage(
        fullbright,
        NO_GLOW,
        1,
        1,
      );
    }
  } catch (e) {
    conPrintf("Couldn't load " + base + ": " + (e as Error).message + "\n");
  }
}

// An external glow image is added over the base, which has all its colours:
// alpha 0 keeps gl_fullbrights 0 from adding it there too
function _worldGlow(rgba: Uint8Array): Uint8Array {
  for (let i = 3; i < rgba.length; i += 4) rgba[i] = 0;
  return rgba;
}

// New RGBA pixels, top row first, for a texture already in use. Disposing
// it first frees the GL texture, so the next draw allocates one of the new
// size; the materials keep the texture object.
function glSetTextureImage(
  texture: THREE.Texture,
  data: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
): void {
  texture.dispose();
  texture.image = { data: data, width: width, height: height };
  texture.needsUpdate = true;
}

/**
 * An alias skin's fullbright mask from a _glow or _luma image. The alias
 * shader (gl_mesh.ts AliasMaterial) shows the skin unlit by the mask's alpha,
 * where QSS adds the glow image's colour to the lit skin, so the alpha is the
 * glow's brightest channel: the skin glows where the glow image is bright.
 * Deliberate deviation: a glow colour unlike the skin's is not shown.
 */
export function glGlowMask(data: Uint8Array | Uint8ClampedArray): Uint8Array {
  const mask = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i += 4) {
    const m = Math.max(data[i], data[i + 1], data[i + 2]);
    mask[i + 3] = (m * data[i + 3] + 127) / 255 | 0;
  }
  return mask;
}

// Attach GPU texture to model.ts's fallback r_notexture_mip descriptor

function glCreateFallbackTexture(fallback: texture_t): void {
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

  const texture = new THREE.DataTexture(rgba, 16, 16, THREE.RGBAFormat);
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.needsUpdate = true;
  fallback.gl_texture = _asQuakeTexture(texture);
}

// A 32-bit sprite frame (QSS gl_model.c, spr32): TexMgr_LoadImage's SRC_RGBA
// with TEXPREF_ALPHA and TEXPREF_NOPICMIP, so no gl_picmip, and
// TexMgr_AlphaEdgeFix recolours the transparent texels.
export function glLoadSpriteRGBA(
  name: string,
  width: number,
  height: number,
  data: Uint8Array,
): QuakeTexture {
  const rgba = data.slice(0, width * height * 4);
  TexMgr_AlphaEdgeFix(rgba, width, height);

  const texture = _asQuakeTexture(
    new THREE.DataTexture(rgba, width, height, THREE.RGBAFormat),
  );
  texture.name = name;
  glSetTextureFilter(texture, true);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.generateMipmaps = true;
  texture.anisotropy = glTextureAnisotropy();
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  glRegisterTexture(texture);
  model_state.loadmodel?._threeTextures.add(texture);
  return texture;
}

/**
 * The three.js renderer's ModelUploader (docs/design/engine-interfaces.md 2.2): the
 * GPU texture and mesh calls model loading makes. Renderer.models.
 */
export const glModelUploader: ModelUploader = {
  initCvars: () => {
    cvarRegisterVariable(gl_subdivide_size);
  },
  unregisterTexture: glUnregisterGpuTexture,
  createFallbackTexture: glCreateFallbackTexture,
  loadTexture: glLoadTexture,
  loadSpriteRGBA: glLoadSpriteRGBA,
  loadExternalTexture: glLoadExternalTexture,
  loadExternalSkin: glLoadExternalSkin,
  subdivideSurface: glSubdivideSurface,
  makeAliasModelDisplayLists: glMakeAliasModelDisplayLists,
  loadMD5MeshModel: modLoadMD5MeshModel,
  initSky: rInitSky,
  checkAnisotropy: glCheckAnisotropy,
  novis: () => r_novis.value,
  fullbright: () => vid.fullbright,
  nolerpList: () => r_nolerp_list.string,
};

/**
 * Registers glModelUploader with model.ts (rInit, through Renderer.init).
 * Not at import: only a host with a renderer has an uploader, so the
 * dedicated and headless hosts load models CPU-only.
 */
export function glModelUploadInit(): void {
  Mod_RegisterUploader(glModelUploader);
}

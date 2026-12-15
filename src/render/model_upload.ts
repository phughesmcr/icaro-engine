// Origin: WinQuake/gl_model.c; WinQuake/gl_draw.c; QuakeSpasm Quake/gl_model.c; QuakeSpasm Quake/gl_texmgr.c; QuakeSpasm Quake/gl_sky.c; Ironwail Quake/gl_model.c; Ironwail Quake/gl_texmgr.c; Ironwail Quake/gl_sky.c; Quakespasm-Spiked Quake/gl_model.c
// GL_LoadTexture, R_InitTextures, TexMgr_AlphaEdgeFix,
// gl_texture_anisotropy and Sky_LoadTexture (via R_InitSky).
// The renderer side of model loading, split out of the model code
// (load.ts) so the loaders (brush.ts, alias.ts, sprite.ts) don't import three:
// Three.js textures, the sky layers, warp polygons (warp.ts), alias
// display lists (mesh.ts) and MD5 meshes (md5_mesh.ts).

import { BSPVERSION_QUAKE64 } from "../sim/model/bspfile.ts";
import * as THREE from "three";
import {
  gl_texture_anisotropy,
  modRegisterUploader,
} from "../sim/model/load.ts";
import { d8to24table, vid, vidState } from "../platform/vid_state.ts";
import { cvarRegisterVariable, cvarSetValue } from "../console/cvar.ts";
import {
  glPolyForUnlitSurface as glPolyForUnlitSurfaceWarp,
  glSubdivideSurface as glSubdivideSurfaceWarp,
  glWarpSetLoadmodel,
  rInitSky as rInitSkyWarp,
} from "./warp.ts";
import { aliasMakeDisplayLists } from "./frontend/alias_mesh.ts";
import {
  glLoadSkelModel as glLoadSkelModelMd5,
  modLoadMD5MeshModel as modLoadMD5MeshModelMd5,
} from "./frontend/md5_mesh.ts";
import { r_nolerp_list, r_noshadow_list } from "./frontend/refdef.ts";
import { conPrintf } from "../console/print.ts";
import {
  imageFindExternal,
  imageLoadExternal,
  texmgrAlphaEdgeFix,
} from "../fs/image.ts";
import {
  _allGameTextures,
  asQuakeTexture,
  gl_subdivide_size,
  glRegisterTexture,
  glResampleTexture8,
  glScaledTextureSize,
  glSetTextureFilter,
  r_novis,
} from "./definitions.ts";
import { modelState } from "../sim/model/model_state.ts";
import type { AliasHdr, Model, MSurface, Texture } from "../sim/model/types.ts";
import type { ModelUploader } from "../platform/ports/render_port.ts";
import type {
  PalettedDesc,
  SceneResources,
  TextureDesc,
} from "../platform/ports/scene_port.ts";
import type { QuakeTexture } from "./definitions.ts";
import {
  rTexture,
  rTextureAdd,
  rTextureDispose,
  rTextureReplace,
} from "./texture_handles.ts";
import { rCreateAliasMesh, rMeshDispose } from "./mesh_handles.ts";
import { glSkelCreateMesh } from "./skeleton_draw.ts";
import { rClearWorld, rLoadBrushModel, rLoadWorld } from "./world_load.ts";
import {
  uploadOwn,
  uploadSpriteRGBA,
  uploadTexture,
} from "./frontend/model_upload.ts";

// GL_LoadTexture: 8-bit paletted pixels -> THREE.DataTexture. Unlike GLQuake it
// doesn't dedupe by name: the uploader gives each a handle the loading model
// owns, freed in modClearAll; `name` only labels them for GPU debuggers.
// gl_picmip and gl_max_size shrink the upload as GL_Upload32 does; like
// GLQuake they take effect on the next map load. Texture coordinates are
// normalised by the miptex size, not the upload size, so they are unaffected.
// splitFullbright puts the fullbright pixels (palette 224-255) in a second
// texture, texture._fullbright. keepBase leaves them in the base texture too
// (alias skins: the fullbright texture's alpha is the mask the alias shader
// mixes by); without it they are blacked out of the base (world textures,
// drawn with the fullbright texture as an emissive map).
// fence marks a world cutout ('{') texture, passed with alpha set (Ironwail's
// TEXPREF_ALPHA): index 255 is transparent, texmgrAlphaEdgeFix recolours
// those texels, and texture._cutout tells world_meshes.ts to alpha-test it. As in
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
    // table's entry 255 has alpha 0 (vidSetPalette), so a transparent
    // texel (MF_HOLEY skins, sprites) keeps the palette RGB for the filter
    // and mipmaps to blend, not black. Fence textures replace it below
    // (texmgrAlphaEdgeFix).
    const color = d8to24table[palIdx];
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
        // shader the base was blacked out (materials.ts _worldTexel). A
        // fence's is Ironwail's d_8to24table_fbright_fence, which
        // texmgrAlphaEdgeFix averages in. A skin's alpha is its mask.
        fbRgba[i * 4 + 3] = 255;
      }
    }

    if (fence === true && hasTransparent === true) {
      texmgrAlphaEdgeFix(fbRgba, width, height);
    }

    fullbrightTexture = asQuakeTexture(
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
  }

  // Ironwail runs it on the 32-bit base level only (after the fullbright
  // black-out: the NOBRIGHT fence palette); its mipmaps are plain 2x2 RGBA
  // averages, as WebGL's generateMipmap makes.
  if (fence === true && hasTransparent === true) {
    texmgrAlphaEdgeFix(rgba, width, height);
  }

  const texture = asQuakeTexture(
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

  return texture;
}

export function glPolyForUnlitSurface(s: MSurface): void {
  glWarpSetLoadmodel(modelState.loadmodel);
  glPolyForUnlitSurfaceWarp(s);
}

export function glSubdivideSurface(s: MSurface): void {
  glWarpSetLoadmodel(modelState.loadmodel);
  glSubdivideSurfaceWarp(s);
}

// The front-end meshes an .mdl and gives this backend its streams
export function glMakeAliasModelDisplayLists(
  mod: Model,
  hdr: AliasHdr,
): void {
  aliasMakeDisplayLists(threeResources, mod, hdr);
}

// md5_mesh.ts parses the rerelease's MD5 replacement and builds its GPU data
export function modLoadMD5MeshModel(
  mod: Model,
  meshText: string,
  animText: string | null,
): AliasHdr | null {
  return modLoadMD5MeshModelMd5(threeResources, mod, meshText, animText);
}

// The renderer's part of an IQM: its mesh and skin (md5_mesh.ts)
export function glLoadSkelModel(mod: Model, hdr: AliasHdr): void {
  glLoadSkelModelMd5(threeResources, mod, hdr);
}

export function rInitSky(tx: Texture): void {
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
  const result = rInitSkyWarp(mt, d8to24table);
  if (result === null) {
    return; // as QuakeSpasm: no sky (Mod_ClearAll already cleared the last map's)
  }

  modelState.solidskytexture = uploadOwn(
    rTextureAdd(asQuakeTexture(result.solidTexture)),
  );
  modelState.alphaskytexture = uploadOwn(
    rTextureAdd(asQuakeTexture(result.alphaTexture)),
  );
}

// gl_texture_anisotropy
//
// Deliberate deviation, from QuakeSpasm (gl_texmgr.c): anisotropic filtering
// for mipmapped textures. The default, 1, is off, as in GLQuake. QS clamps the
// cvar to [1, the driver's maximum] in a callback (TexMgr_Anisotropy_f) and
// re-filters every mipmapped texture; this port's cvars have no callbacks,
// so glCheckAnisotropy does it when the value changes (world_surfaces.ts
// rDrawWorld calls it each frame). Three.js only applies anisotropy to
// textures whose min filter is *_MIPMAP_LINEAR and mag filter isn't
// GL_NEAREST, so it shows only with such a gl_texturemode.

let _appliedAnisotropy = 1;

function glMaxAnisotropy(): number {
  if (vidState.renderer === null) return 1;
  if (typeof vidState.renderer.getMaxAnisotropy === "function") {
    return Math.max(vidState.renderer.getMaxAnisotropy(), 1);
  }
  if (
    vidState.renderer.capabilities != null &&
    typeof vidState.renderer.capabilities.getMaxAnisotropy === "function"
  ) {
    return Math.max(vidState.renderer.capabilities.getMaxAnisotropy(), 1);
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
// _luma image as the fullbright layer (tx->fullbright). brush.ts chooses
// the files for world textures, alias.ts for skins (QSS naming).

// The installs still running (glWaitExternalTextures)
const pendingExternal = new Set<Promise<void>>();

// The fullbright layer's pixel for "no fullbrights": black, with alpha 0 (an
// alias skin's mask; a world texture's glow is never added to its base)
const NO_GLOW = new Uint8Array([0, 0, 0, 0]);

/**
 * Replaces handle's texture, made by glLoadTexture from the 8-bit pixels, with the
 * image file base (imageFindExternal), and its fullbright layer with the
 * image file glow (base's _glow or _luma, or null). mask is true for an alias
 * skin, whose fullbright layer is a mask (glGlowMask).
 *
 * Deliberate deviations from QuakeSpasm:
 * - The images are fetched and decoded after the load (game_files.ts defers image
 *   files, and the browser decodes png and jpg only asynchronously), so the
 *   8-bit texture shows until they arrive. They are then written into the same
 *   texture objects, so the materials already made with them need no change.
 * - A glow image on a texture with no fullbright pixels gets a blank
 *   fullbright layer now, for the same reason.
 * - gl_picmip and gl_max_size don't shrink the images.
 */
export function glLoadExternalTexture(
  handle: number,
  base: string,
  glow: string | null,
  mask: boolean,
): void {
  const texture = rTexture(handle);
  if (texture === null) return;
  if (glow !== null && texture._fullbright === undefined) {
    const fullbright = asQuakeTexture(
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
    texture._fullbright = fullbright; // the handle frees it with the base
  }

  const install = glInstallExternalTexture(handle, base, glow, mask);
  pendingExternal.add(install);
  install.finally(() => pendingExternal.delete(install));
}

/**
 * External alias skins, which QuakeSpasm and Ironwail don't have for .mdl:
 * QSS gl_model.c Mod_LoadAllSkins' DarkPlaces naming, name being
 * <model>_<skinnum> (progs/player.mdl_0), with name_glow, else name_luma, as
 * the fullbright layer. As in QSS, only single skins are looked for, not skin
 * groups. Not ported: QSS's gl_load24bit cvar (default 1), and the _pants and
 * _shirt layers. The front-end builds a coloured player's skin from the
 * 8-bit texels (frontend/player_skin.ts), so that keeps the original skin.
 */
export function glLoadExternalSkin(handle: number, name: string): void {
  const base = imageFindExternal(name);
  if (base === null) {
    return;
  }

  let glow = imageFindExternal(name + "_glow");
  if (glow === null) {
    glow = imageFindExternal(name + "_luma");
  }

  glLoadExternalTexture(handle, base, glow, true);
}

/** Resolves when every external texture asked for so far is in place. */
export async function glWaitExternalTextures(): Promise<void> {
  while (pendingExternal.size > 0) {
    await Promise.all(pendingExternal);
  }
}

async function glInstallExternalTexture(
  handle: number,
  base: string,
  glow: string | null,
  mask: boolean,
): Promise<void> {
  try {
    const images = await Promise.all([
      imageLoadExternal(base),
      glow !== null ? imageLoadExternal(glow) : null,
    ]);
    const image = images[0];
    const glowImage = images[1];

    // modClearAll freed the handle while the images were fetched (handles
    // aren't reused, so a freed one stays null)
    const texture = rTexture(handle);
    if (texture === null) {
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
 * shader (mesh.ts AliasMaterial) shows the skin unlit by the mask's alpha,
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

// Give load.ts's fallback rNotextureMip descriptor its texture handle

function glCreateFallbackTexture(fallback: Texture): void {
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
  fallback.glTexture = rTextureAdd(asQuakeTexture(texture));
}

// RGBA pixels -> THREE.DataTexture, filtered by gl_texturemode
function glCreateRGBA(
  name: string,
  width: number,
  height: number,
  rgba: Uint8Array,
  mipmap: boolean,
): QuakeTexture {
  const texture = asQuakeTexture(
    new THREE.DataTexture(rgba, width, height, THREE.RGBAFormat),
  );
  texture.name = name;
  glSetTextureFilter(texture, mipmap);
  // A texture that is NearestFilter both ways is compiled into the shader as
  // a textureLoad with no sampler (three's WGSLNodeBuilder.isUnfilterable),
  // and a linear texture put in its place by a material that shares the
  // program would stay nearest. With one level the mipmap filter changes
  // nothing else.
  if (mipmap === false && texture.minFilter === THREE.NearestFilter) {
    texture.minFilter = THREE.NearestMipmapNearestFilter;
  }
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.generateMipmaps = mipmap;
  if (mipmap) texture.anisotropy = glTextureAnisotropy();
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  glRegisterTexture(texture);
  return texture;
}

function textureFrom(desc: TextureDesc): QuakeTexture {
  return glCreateRGBA(
    desc.name,
    desc.width,
    desc.height,
    desc.pixels,
    desc.mipmap,
  );
}

function palettedFrom(desc: PalettedDesc): QuakeTexture {
  return glLoadTexture(
    desc.name,
    desc.width,
    desc.height,
    desc.pixels,
    desc.mipmap,
    desc.alpha,
    desc.splitFullbright,
    desc.keepBase,
    desc.fence,
  );
}

/**
 * The three.js backend's SceneResources (three_scene.ts threeScene.resources).
 * The uploader below loads its paletted and sprite textures through it
 * (frontend/model_upload.ts, which gives the handles to the model being
 * loaded); its alias hooks give a header its mesh (mesh_handles.ts). The world
 * loads and clears through world_load.ts.
 */
export const threeResources: SceneResources = {
  createTexture: (desc) => rTextureAdd(textureFrom(desc)),
  createPalettedTexture: (desc) => rTextureAdd(palettedFrom(desc)),
  // a freed handle frees the texture again: its pixels have nowhere to go
  replaceTexture: (handle, desc) =>
    void rTextureReplace(
      handle,
      "splitFullbright" in desc ? palettedFrom(desc) : textureFrom(desc),
    ),
  loadExternalTexture: glLoadExternalTexture,
  loadExternalSkin: glLoadExternalSkin,
  disposeTexture: rTextureDispose,
  createAliasMesh: (desc) =>
    desc.kind === "mdl" ? rCreateAliasMesh(desc) : glSkelCreateMesh(desc),
  disposeMesh: rMeshDispose,
  loadWorld: rLoadWorld,
  loadBrushModel: rLoadBrushModel,
  clearWorld: rClearWorld,
};

/**
 * The three.js renderer's ModelUploader (docs/design/engine-interfaces.md 2.2): the
 * GPU texture and mesh calls model loading makes. Renderer.models.
 */
export const glModelUploader: ModelUploader = {
  initCvars: () => {
    cvarRegisterVariable(gl_subdivide_size);
  },
  disposeTexture: rTextureDispose,
  createFallbackTexture: glCreateFallbackTexture,
  loadTexture: (name, width, height, data, mipmap, alpha, split, keep, fence) =>
    uploadTexture(
      threeResources,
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
    uploadSpriteRGBA(threeResources, name, width, height, data),
  loadExternalTexture: glLoadExternalTexture,
  loadExternalSkin: glLoadExternalSkin,
  subdivideSurface: glSubdivideSurface,
  polyForUnlitSurface: glPolyForUnlitSurface,
  makeAliasModelDisplayLists: glMakeAliasModelDisplayLists,
  loadSkelModel: glLoadSkelModel,
  loadMD5MeshModel: modLoadMD5MeshModel,
  initSky: rInitSky,
  checkAnisotropy: glCheckAnisotropy,
  novis: () => r_novis.value,
  fullbright: () => vid.fullbright,
  nolerpList: () => r_nolerp_list.string,
  noshadowList: () => r_noshadow_list.string,
};

/**
 * Registers glModelUploader with load.ts (rInit, through Renderer.init).
 * Not at import: only a host with a renderer has an uploader, so the
 * dedicated and headless hosts load models CPU-only.
 */
export function glModelUploadInit(): void {
  modRegisterUploader(glModelUploader);
}

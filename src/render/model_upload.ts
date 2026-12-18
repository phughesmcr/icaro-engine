// Origin: WinQuake/gl_model.c; WinQuake/gl_draw.c; QuakeSpasm Quake/gl_model.c; QuakeSpasm Quake/gl_texmgr.c; Ironwail Quake/gl_model.c; Ironwail Quake/gl_texmgr.c; Quakespasm-Spiked Quake/gl_model.c
// GL_LoadTexture, TexMgr_AlphaEdgeFix and gl_texture_anisotropy.
// The three.js backend's SceneResources: the textures, and the calls that make
// meshes and the world. The model loader's uploader, which makes the pixels
// and calls these, is in frontend/model_upload.ts.

import * as THREE from "three";
import {
  d8to24table,
  gl_texture_anisotropy,
  vid,
  vidState,
} from "../platform/vid_state.ts";
import { cvarSetValue } from "../console/cvar.ts";
import { conPrintf } from "../console/print.ts";
import { comReleaseFile } from "../fs/game_files.ts";
import { gl_max_size } from "./shared/cvars.ts";
import {
  type DecodedImage,
  imageFindExternal,
  imageLoadExternal,
  imageSizeExternal,
  texmgrAlphaEdgeFix,
} from "../fs/image.ts";
import {
  _allGameTextures,
  asQuakeTexture,
  gl_picmip,
  glRegisterTexture,
  glResampleTexture8,
  glScaledTextureSize,
  glSetTextureFilter,
  glShrinkImage,
  glShrunkSize,
  glUpdateTextureFiltering,
} from "./definitions.ts";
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
import { worldarraysArrive, worldarraysKept } from "./world_arrays.ts";
import { rCreateCubeTexture, rSetSkyBox, rSetSkyLayers } from "./sky_chain.ts";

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
  let hasTransparent = false;
  const scaled = glScaledTextureSize(width, height);
  if (scaled.width !== width || scaled.height !== height) {
    // Asked of the whole texture, as TexMgr_LoadImage8 does: the texels kept
    // may all be opaque, and an external image still needs the alpha test
    if (fence && alpha) {
      hasTransparent = data.subarray(0, width * height).includes(255);
    }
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

// gl_texture_anisotropy
//
// Deliberate deviation, from QuakeSpasm (gl_texmgr.c): anisotropic filtering
// for mipmapped textures (1 is off, as in GLQuake). QS clamps the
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

// The size reads still running (glExternalSizesReady)
const pendingSizes = new Set<Promise<void>>();

/** How long the size reads may take, in all: the ones not read by then are left out of the arrays */
export const SIZE_WAIT_MS = 2000;

// The reads that began when none were running are a round, with one deadline.
// A read that ends after its round expired sets nothing.
let sizeRound = 0;
let sizeSettled: Promise<void> | null = null;
let sizeSettle: (() => void) | null = null;
let sizeTimer: ReturnType<typeof setTimeout> | undefined;

function glStartSizeRound(): void {
  sizeRound++;
  sizeSettled = new Promise<void>((resolve) => sizeSettle = resolve);
  sizeTimer = setTimeout(() => {
    // the reads still running are let go, so that a stalled request holds
    // up this map and no later one
    sizeRound++;
    pendingSizes.clear();
    conPrintf("Replacement image sizes not all read in time\n");
    glEndSizeRound();
  }, SIZE_WAIT_MS);
}

function glEndSizeRound(): void {
  clearTimeout(sizeTimer);
  sizeSettled = null;
  sizeSettle?.();
  sizeSettle = null;
}

/**
 * Not in C: the signon that wanted the sizes is gone (a disconnect, a newer
 * level), so the reads and the wait end, and the next map's textures start a
 * round of their own. The images of the textures asked for are not fetched.
 */
export function glCancelExternalSizes(): void {
  if (sizeSettled === null) return;
  sizeRound++;
  pendingSizes.clear();
  glEndSizeRound();
}

/**
 * Not in C: null when no replacement's size is being read, else a promise that
 * resolves once every one is, or after SIZE_WAIT_MS (the client waits for it
 * before the world is built, since the world's texture arrays are sized by
 * them; a texture whose size wasn't read keeps a batch of its own).
 */
export function glExternalSizesReady(): Promise<void> | null {
  return sizeSettled;
}

// Reads the headers of a world texture's images and records the size they
// will have when shrunk (QuakeTexture._extSize), as glInstallExternalTexture
// will shrink them: the same cvars, read in the same turn.
async function glReadExternalSize(
  texture: QuakeTexture,
  base: string,
  glow: string | null,
  round: number,
  mip: number,
  maxSize: number,
): Promise<void> {
  const cutout = texture._cutout === true;
  texture._extSize = null;
  try {
    const [size, glowSize] = await Promise.all([
      glShrunkExternalSize(base, cutout ? "cutout" : "opaque", mip, maxSize),
      glow !== null ? glShrunkExternalSize(glow, "glow", mip, maxSize) : null,
    ]);
    if (size === null || round !== sizeRound) return;
    if (glow !== null) {
      // the glow is a layer of the base's array, so it must be as big
      if (glowSize === null) return;
      if (glowSize.width !== size.width || glowSize.height !== size.height) {
        return;
      }
    }
    texture._extSize = {
      width: size.width,
      height: size.height,
      glow: glow !== null,
    };
  } catch {
    // an unreadable header leaves the texture on a batch of its own
  }
}

// The size an image file will have shrunk: from the image the cache kept of a
// map before (whose file is let go, so a restart doesn't ask for it again),
// else from the file's header
async function glShrunkExternalSize(
  filename: string,
  use: ImageUse,
  mip: number,
  maxSize: number,
): Promise<{ width: number; height: number } | null> {
  // only a kept image that has loaded: one still on its way (a restart while
  // the pictures download) would hold the wait for its whole body
  const kept = _shrunkImages.get(_imageKey(filename, use, mip, maxSize));
  if (kept !== undefined && kept.size !== null) return kept.size;
  const head = await imageSizeExternal(filename);
  return head === null ?
    null :
    glShrunkSize(head.width, head.height, mip, maxSize);
}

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
 *   The world's texture arrays are sized by the images' headers, which the
 *   client waits for before the map is built (glExternalSizesReady, a ranged
 *   read each); the image is written into its layer when it arrives
 *   (world_arrays.ts worldarraysArrive). A texture whose size can't be
 *   read (a .jpg or .pcx, a glow image of another size) keeps a batch of
 *   its own.
 * - A glow image on a texture with no fullbright pixels gets a blank
 *   fullbright layer now, for the same reason.
 *
 * gl_picmip and gl_max_size shrink the images (glShrinkImage) as they are when
 * the model loads, like its 8-bit textures, whenever the images arrive.
 */
export function glLoadExternalTexture(
  handle: number,
  base: string,
  glow: string | null,
  mask: boolean,
): void {
  const texture = rTexture(handle);
  if (texture === null) return;
  texture._external = true;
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

  // the cvars as they are now, whenever the images arrive
  const mip = gl_picmip.value;
  const maxSize = gl_max_size.value;
  let install: Promise<void>;
  if (mask === false) {
    // the images are fetched once every size is read (or the wait is over),
    // so that the reads aren't queued behind the pictures
    if (pendingSizes.size === 0) glStartSizeRound();
    const settled = sizeSettled!;
    const round = sizeRound;
    const sizes = glReadExternalSize(
      texture,
      base,
      glow,
      round,
      mip,
      maxSize,
    );
    pendingSizes.add(sizes);
    sizes.finally(() => {
      pendingSizes.delete(sizes);
      if (pendingSizes.size === 0 && round === sizeRound) glEndSizeRound();
    });
    install = settled.then(() =>
      rTexture(handle) === null ?
        undefined :
        glInstallExternalTexture(handle, base, glow, mask, mip, maxSize)
    );
  } else {
    install = glInstallExternalTexture(handle, base, glow, mask, mip, maxSize);
  }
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
  mip: number,
  maxSize: number,
): Promise<void> {
  // QuakeSpasm's TEXPREF_ALPHA: fences, and every external skin (QSS)
  const cutout = mask === true || rTexture(handle)?._cutout === true;
  try {
    const images = await Promise.all([
      _loadImage(base, cutout ? "cutout" : "opaque", mip, maxSize),
      glow !== null ?
        _loadImage(glow, mask === true ? "mask" : "glow", mip, maxSize) :
        null,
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
    glSetTextureImage(texture, image);

    // QuakeSpasm: an external image's fullbright layer is its glow image or
    // none; the 8-bit pixels' fullbrights don't apply to it
    const fullbright = texture._fullbright;
    if (fullbright !== undefined && fullbright !== null) {
      glSetTextureImage(
        fullbright,
        glowImage ?? { data: NO_GLOW, width: 1, height: 1 },
      );
    }
    // a world texture in a texture array takes its layers from the images
    worldarraysArrive(
      texture,
      image,
      glowImage,
    );
  } catch (e) {
    conPrintf("Couldn't load " + base + ": " + (e as Error).message + "\n");
  }
}

/** What an image is for, which decides how its pixels are prepared */
type ImageUse = "opaque" | "cutout" | "glow" | "mask";

interface ShrunkImage {
  /** a model has asked for it since the last loadWorld */
  asked: boolean;
  /** its size, once it has loaded */
  size: { width: number; height: number } | null;
  readonly load: Promise<DecodedImage | null>;
}

// The images gl_picmip and gl_max_size shrank, by file, use and limits, so that
// loading the same map again (every restart) doesn't fetch them again: their
// files' bytes are let go. The textures share the pixels, which nothing writes
// to. loadWorld drops the ones its map didn't ask for (_dropUnasked).
const _shrunkImages = new Map<string, ShrunkImage>();

function _imageKey(
  filename: string,
  use: ImageUse,
  mip: number,
  maxSize: number,
): string {
  return `${filename}|${use}|${mip}|${maxSize}`;
}

// The image file, shrunk and ready for its texture
function _loadImage(
  filename: string,
  use: ImageUse,
  mip: number,
  maxSize: number,
): Promise<DecodedImage | null> {
  const key = _imageKey(filename, use, mip, maxSize);
  const known = _shrunkImages.get(key);
  if (known !== undefined) {
    known.asked = true;
    return known.load;
  }
  // only a shrunk image is kept: a full-size one would be a second copy of
  // the file, whose bytes stay
  const forget = () => {
    if (_shrunkImages.get(key) === entry) _shrunkImages.delete(key);
  };
  const entry: ShrunkImage = {
    asked: true,
    size: null,
    load: _readImage(filename, use, mip, maxSize, forget),
  };
  entry.load.then((image) => {
    if (image !== null) {
      entry.size = { width: image.width, height: image.height };
    }
  }, () => {});
  _shrunkImages.set(key, entry);
  return entry.load;
}

async function _readImage(
  filename: string,
  use: ImageUse,
  mip: number,
  maxSize: number,
  forget: () => void,
): Promise<DecodedImage | null> {
  let shrunk = false;
  try {
    const image = await imageLoadExternal(filename);
    if (image === null) return null;
    const small = glShrinkImage(image, use === "cutout", mip, maxSize);
    shrunk = small !== image;
    // an uncompressed .tga kept in memory is as big as the pixels just saved
    if (shrunk) {
      comReleaseFile(filename);
      worldarraysKept.add(small);
    }
    if (use === "glow") _worldGlow(small.data);
    if (use !== "mask") return small;
    return {
      data: glGlowMask(small.data),
      width: small.width,
      height: small.height,
    };
  } finally {
    if (shrunk === false) forget();
  }
}

// Lets go of the images no model has asked for since the last map was built
function _dropUnasked(): void {
  for (const [key, image] of _shrunkImages) {
    if (image.asked === false) _shrunkImages.delete(key);
    image.asked = false;
  }
}

// An external glow image is added over the base, which has all its colours:
// alpha 0 keeps gl_fullbrights 0 from adding it there too
function _worldGlow(rgba: Uint8Array): void {
  for (let i = 3; i < rgba.length; i += 4) rgba[i] = 0;
}

// New RGBA pixels, top row first, for a texture already in use. Disposing
// it first frees the GL texture, so the next draw allocates one of the new
// size; the materials keep the texture object.
function glSetTextureImage(texture: THREE.Texture, image: DecodedImage): void {
  texture.dispose();
  texture.image = image;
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

/**
 * TextureDesc's `filter`: one level, filtered the same both ways, and not
 * registered, so gl_texturemode and gl_texture_anisotropy never change it. The
 * checkerboard (`raw` too) and the sky's layers.
 */
function glCreateFixed(
  desc: TextureDesc,
  filter: "nearest" | "linear",
): QuakeTexture {
  const texture = asQuakeTexture(
    new THREE.DataTexture(
      desc.pixels,
      desc.width,
      desc.height,
      THREE.RGBAFormat,
    ),
  );
  texture.name = desc.name;
  const threeFilter = filter === "nearest" ?
    THREE.NearestFilter :
    THREE.LinearFilter;
  texture.magFilter = threeFilter;
  texture.minFilter = threeFilter;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  if (desc.raw !== true) texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

function textureFrom(desc: TextureDesc): QuakeTexture {
  if (desc.filter !== undefined) return glCreateFixed(desc, desc.filter);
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
 * The model loader's uploader calls it (frontend/model_upload.ts, which gives
 * the handles to the model being loaded); an alias model's header gets its
 * mesh from mesh_handles.ts. The world loads and clears through world_load.ts,
 * and the sky is sky_chain.ts's.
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
  externalSizesReady: glExternalSizesReady,
  cancelExternalSizes: glCancelExternalSizes,
  loadExternalSkin: glLoadExternalSkin,
  createCubeTexture: rCreateCubeTexture,
  disposeTexture: rTextureDispose,
  textureModeChanged: glUpdateTextureFiltering,
  createAliasMesh: (desc) =>
    desc.kind === "mdl" ? rCreateAliasMesh(desc) : glSkelCreateMesh(desc),
  disposeMesh: rMeshDispose,
  loadWorld(world) {
    rLoadWorld(world);
    _dropUnasked(); // the map's models have all been loaded by now
  },
  loadBrushModel: rLoadBrushModel,
  clearWorld: rClearWorld,
  setSkyLayers: rSetSkyLayers,
  setSkyBox: rSetSkyBox,
};

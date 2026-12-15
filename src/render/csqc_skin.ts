// Origin: FTEQW engine/gl/gl_alias.c
/**
 * The image a CSQC program's custom skin makes an alias entity wear
 * (src/client/csqc/skin.ts): the image of its `replace` line, loaded from
 * the paks when first asked for. mesh.ts draws it in place of the row's skin;
 * null means the row's skin, which shows while an image loads and when it
 * can't be loaded. Its `q1upper` and `q1lower` colours are the front-end's
 * (render/frontend/player_skin.ts), as a handle in the row.
 *
 * Deviations from FTEQW: an image keeps no fullbright layer; the images are
 * kept until the renderer is shut down (a program names few).
 *
 * @module
 */
import * as THREE from "three";
import { conPrintf } from "../console/print.ts";
import { imageFindExternal, imageLoadExternal } from "../fs/image.ts";
import { comFileExists, comReleaseFile } from "../fs/game_files.ts";
import { gl_max_size } from "./shared/cvars.ts";
import {
  asQuakeTexture,
  gl_picmip,
  glRegisterTexture,
  glSetTextureFilter,
  glShrinkImage,
  type QuakeTexture,
} from "./definitions.ts";

interface Loaded {
  texture: QuakeTexture | null;
  failed: boolean;
}

const images = new Map<string, Loaded>();

/** The mask that says an image has no fullbright pixels */
let noGlow: QuakeTexture | null = null;

function blankGlow(): QuakeTexture {
  if (noGlow === null) {
    noGlow = asQuakeTexture(
      new THREE.DataTexture(new Uint8Array(4), 1, 1, THREE.RGBAFormat),
    );
    noGlow.name = "csqcskin:noglow";
    glSetTextureFilter(noGlow, false);
    noGlow.colorSpace = THREE.SRGBColorSpace;
    noGlow.needsUpdate = true;
    glRegisterTexture(noGlow);
  }
  return noGlow;
}

function findImage(name: string): string | null {
  if (comFileExists(name) >= 0) return name;
  return imageFindExternal(name) ?? imageFindExternal("textures/" + name);
}

function startLoad(name: string): Loaded {
  const entry: Loaded = { texture: null, failed: false };
  images.set(name, entry);
  const file = findImage(name);
  if (file === null) {
    entry.failed = true;
    conPrintf("customskin: no image %s\n", name);
    return entry;
  }
  const mip = gl_picmip.value;
  const maxSize = gl_max_size.value;
  imageLoadExternal(file).then((decoded) => {
    if (decoded === null) {
      entry.failed = true;
      conPrintf("customskin: can't load %s\n", file);
      return;
    }
    const image = glShrinkImage(decoded, true, mip, maxSize);
    if (image !== decoded) comReleaseFile(file);
    const texture = asQuakeTexture(
      new THREE.DataTexture(
        image.data,
        image.width,
        image.height,
        THREE.RGBAFormat,
      ),
    );
    texture.name = "csqcskin:" + name;
    glSetTextureFilter(texture, true);
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.generateMipmaps = true;
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.needsUpdate = true;
    texture._fullbright = blankGlow();
    glRegisterTexture(texture);
    entry.texture = texture;
  }, (e) => {
    entry.failed = true;
    conPrintf("customskin: %s: %s\n", file, String(e));
  });
  return entry;
}

/**
 * The image `name` (the row's `skinImage`) an entity wears in place of its
 * row's skin, or null for the row's own: no image, or not loaded (yet).
 */
export function rCustomSkinImage(name: string): QuakeTexture | null {
  if (name === "") return null;
  const entry = images.get(name) ?? startLoad(name);
  return entry.texture;
}

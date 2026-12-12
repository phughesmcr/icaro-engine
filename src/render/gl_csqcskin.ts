// Origin: FTEQW engine/gl/gl_alias.c
/**
 * The textures a CSQC program's custom skin makes an alias entity wear
 * (core/client/cl_csqc_skin.ts): the image of its `replace` line, loaded from
 * the paks when first asked for, and its `q1upper` and `q1lower` colours
 * applied to the model's own skin as a player's colours are
 * (gl_playerskin.ts). gl_mesh.ts draws what this returns in place of the
 * model's skin; null means the model's own, which shows while an image loads
 * and when it can't be loaded.
 *
 * Deviations from FTEQW: an image keeps no fullbright layer; `0xRRGGBB` is
 * the nearest of the thirteen colour rows of the palette, as Quake's colours
 * are rows of it; the images and coloured skins are kept until the renderer
 * is shut down (a program names few).
 *
 * @module
 */
import * as THREE from "three";
import { conPrintf } from "../core/common/common.ts";
import type { EntityCustomSkin } from "../core/common/engine_defs.ts";
import { imageFindExternal, imageLoadExternal } from "../core/draw/image.ts";
import { comFileExists } from "../core/pak/pak.ts";
import { d8to24table } from "../platform/vid_state.ts";
import { buildPlayerSkin } from "./gl_playerskin.ts";
import {
  asQuakeTexture,
  glRegisterTexture,
  glSetTextureFilter,
  type QuakeTexture,
  type RenderAliasHeader,
} from "./glquake.ts";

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
  imageLoadExternal(file).then((image) => {
    if (image === null) {
      entry.failed = true;
      conPrintf("customskin: can't load %s\n", file);
      return;
    }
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

/** Quake's colour 0 to 13 nearest to 0xRRGGBB, by the middle of its row */
function nearestColor(rgb: number): number {
  const r = (rgb >> 16) & 255;
  const g = (rgb >> 8) & 255;
  const b = rgb & 255;
  let best = 0;
  let bestDist = Infinity;
  for (let c = 0; c < 14; c++) {
    const p = d8to24table[c * 16 + 8];
    const dr = (p & 255) - r;
    const dg = ((p >> 8) & 255) - g;
    const db = ((p >> 16) & 255) - b;
    const dist = dr * dr + dg * dg + db * db;
    if (dist < bestDist) {
      bestDist = dist;
      best = c;
    }
  }
  return best;
}

function colorIndex(c: number, unchanged: number): number {
  if (c < 0) return unchanged;
  // SKIN_RGB (cl_csqc_skin.ts) marks a 0xRRGGBB colour
  return c >= 0x1000000 ? nearestColor(c & 0xffffff) : Math.min(c, 13);
}

/** Most coloured copies of one model's skin kept */
const MAX_COLORED = 16;

const colored = new WeakMap<RenderAliasHeader, Map<number, QuakeTexture>>();

function coloredSkin(
  hdr: RenderAliasHeader,
  skinnum: number,
  upper: number,
  lower: number,
): QuakeTexture | null {
  if (hdr.numskins === 0) return null;
  if (skinnum < 0 || skinnum >= hdr.numskins) skinnum = 0;
  // the top range 16 is colour 1 and the bottom range 96 colour 6: unchanged
  const colors = (colorIndex(upper, 1) << 4) | colorIndex(lower, 6);
  const key = skinnum * 256 + colors;
  let map = colored.get(hdr);
  if (map === undefined) {
    map = new Map();
    colored.set(hdr, map);
  }
  let texture = map.get(key);
  if (texture === undefined) {
    const made = buildPlayerSkin(hdr, skinnum, colors);
    if (made === null) return null;
    if (map.size >= MAX_COLORED) {
      const oldest = map.keys().next().value as number;
      map.get(oldest)!.dispose();
      map.delete(oldest);
    }
    map.set(key, made);
    texture = made;
  }
  return texture;
}

/**
 * What the skin makes an entity of the model wear in place of the model's own
 * skin `skinnum`, or null for the model's own.
 */
export function rCustomSkinTexture(
  skin: EntityCustomSkin,
  hdr: RenderAliasHeader,
  skinnum: number,
): QuakeTexture | null {
  if (skin.image !== "") {
    const entry = images.get(skin.image) ?? startLoad(skin.image);
    return entry.texture;
  }
  if (skin.upper < 0 && skin.lower < 0) return null;
  return coloredSkin(hdr, skinnum, skin.upper, skin.lower);
}

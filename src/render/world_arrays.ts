// Origin: Icaro
// Web-only (no C source): the world's textures as texture arrays, for fewer,
// larger world batches (step 6.6 of docs/archive/architecture-phases-2026-12.md
// and docs/perf/perf-world-batches-2026-12.md).
//
// GLQuake binds one texture per surface chain. Here every world texture of one
// size (and mipmap setting) is a layer of one DataArrayTexture, so one
// BatchedMesh can draw surfaces of many textures: a vertex attribute (texLayer)
// names the layer, and the material samples the array at it.
//
// A texture animation (+0name, +1name...) is a set of layers. A static texture
// writes its layer to the vertices; an animated one writes -1 - slot, and the
// material reads layer = layerMap[slot], which worldarraysAnimate
// rewrites when the animation advances (no material swap, no recompile).
//
// The pixels are held once: the array's buffer is the only copy, and each
// source texture's image.data becomes a view of its layer (brush entities,
// mirrors and a texture-mode change still read the source textures).

import * as THREE from "three";
import { uniformArray } from "three/tsl";
import type { UniformArrayNode } from "three/webgpu";
import type { Texture } from "../sim/model/types.ts";
import {
  glRegisterTexture,
  glSetTextureFilter,
  glUnregisterTexture,
  type QuakeTexture,
} from "./definitions.ts";
import { rTexture } from "./texture_handles.ts";

/**
 * Layers per array. WebGL2 guarantees 256 (MAX_ARRAY_TEXTURE_LAYERS) and so
 * does WebGPU's default maxTextureArrayLayers; a size with more frames than
 * this gets another array, as do lightmap blocks past it (rLightmapArray).
 */
export const WORLD_ARRAY_MAX_LAYERS = 256;

type RgbaImage = { data: Uint8Array; width: number; height: number };

/** The textures of one size: one array of diffuse layers, one of fullbright. */
interface WorldTextureClass {
  /** the order the arrays were made in */
  id: number;
  w: number;
  h: number;
  mip: boolean;
  /** every frame texture, in layer order */
  layers: QuakeTexture[];
  layerOf: Map<QuakeTexture, number>;
  /** the world materials of the animations drawn from this array, by slot */
  anims: number[];
  animSlotOf: Map<Texture, number>;
  /** slot -> the layer the slot's animation is on now; null until built */
  layerMap: UniformArrayNode<"float"> | null;
  diffuseArray: THREE.DataArrayTexture | null;
  fullbrightArray: THREE.DataArrayTexture | null;
}

/** A world texture in an array: the class and the value of texLayer. */
export interface WorldTextureRef {
  cls: WorldTextureClass;
  /** a layer (>= 0), or -1 - slot for an animation (see the file header) */
  code: number;
}

const _classes: WorldTextureClass[] = [];
const _open = new Map<string, WorldTextureClass>();
const _refs = new Map<Texture, WorldTextureRef | null>();

/** The RGBA8 pixels of a texture glLoadTexture made, else null. */
function worldarraysPixels(
  t: QuakeTexture | null | undefined,
): RgbaImage | null {
  if (t == null) return null;
  const img = t.image as Partial<RgbaImage> | null;
  if (img == null || !(img.data instanceof Uint8Array)) return null;
  if (img.width === undefined || img.height === undefined) return null;
  if (img.data.length !== img.width * img.height * 4) return null;
  return img as RgbaImage;
}

/** The textures a base texture's animation shows (itself if it is still). */
function worldarraysFrames(base: Texture): Texture[] {
  const frames: Texture[] = [base];
  if (base.animTotal === 0) return frames;
  for (
    let f = base.animNext;
    f != null && f !== base && frames.length < 100;
    f = f.animNext
  ) {
    frames.push(f);
  }
  return frames;
}

/**
 * Puts the world texture t, and every frame of its animation, into an array
 * of its size and returns where it is, or null when it can't be: a frame has
 * another size or mipmap setting, or no RGBA8 pixels (it keeps a batch of its
 * own). Call worldarraysBuild once every texture is in.
 */
export function worldarraysAdd(
  t: Texture,
  material: number,
): WorldTextureRef | null {
  const known = _refs.get(t);
  if (known !== undefined) return known;

  const frames = worldarraysFrames(t);
  const g0 = rTexture(frames[0].glTexture);
  const first = worldarraysPixels(g0);
  let ok = first !== null && g0 !== null;
  for (let i = 0; ok && i < frames.length; i++) {
    const g = rTexture(frames[i].glTexture);
    const px = worldarraysPixels(g);
    ok = px !== null && px.width === first!.width &&
      px.height === first!.height &&
      g!.generateMipmaps === g0!.generateMipmaps;
  }
  if (!ok) {
    _refs.set(t, null);
    return null;
  }

  const w = first!.width;
  const h = first!.height;
  const mip = g0!.generateMipmaps;
  const key = w + "x" + h + (mip ? "m" : "");
  let cls = _open.get(key);
  let fresh = 0;
  for (const f of frames) {
    if (!cls?.layerOf.has(rTexture(f.glTexture)!)) fresh++;
  }
  if (cls === undefined || cls.layers.length + fresh > WORLD_ARRAY_MAX_LAYERS) {
    cls = {
      id: _classes.length,
      w,
      h,
      mip,
      layers: [],
      layerOf: new Map(),
      anims: [],
      animSlotOf: new Map(),
      layerMap: null,
      diffuseArray: null,
      fullbrightArray: null,
    };
    _classes.push(cls);
    _open.set(key, cls);
  }

  for (const f of frames) {
    const g = rTexture(f.glTexture)!;
    if (!cls.layerOf.has(g)) {
      cls.layerOf.set(g, cls.layers.length);
      cls.layers.push(g);
    }
  }

  let code: number;
  if (t.animTotal > 0) {
    const slot = cls.anims.length;
    cls.anims.push(material);
    cls.animSlotOf.set(t, slot);
    code = -1 - slot;
  } else {
    code = cls.layerOf.get(rTexture(t.glTexture)!)!;
  }
  const ref: WorldTextureRef = { cls, code };
  _refs.set(t, ref);
  return ref;
}

/** The array texture for layers of one size, filtered like its textures. */
function worldarraysMake(
  data: Uint8Array,
  cls: WorldTextureClass,
  like: QuakeTexture,
  name: string,
): THREE.DataArrayTexture {
  const tex = new THREE.DataArrayTexture(data, cls.w, cls.h, cls.layers.length);
  tex.name = name;
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.UnsignedByteType;
  glSetTextureFilter(tex, cls.mip);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = cls.mip;
  if (cls.mip) tex.anisotropy = like.anisotropy;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  glRegisterTexture(tex);
  return tex;
}

/**
 * Builds the arrays of the textures worldarraysAdd took. Each layer's pixels
 * are copied into the array's buffer once and the source texture's image.data
 * is repointed at that layer, so the pixels exist once.
 */
export function worldarraysBuild(): void {
  for (const cls of _classes) {
    if (cls.diffuseArray !== null) continue;
    const n = cls.layers.length;
    const layerBytes = cls.w * cls.h * 4;
    const diffuse = new Uint8Array(layerBytes * n);
    let fullbright: Uint8Array | null = null;
    for (let i = 0; i < n; i++) {
      const src = cls.layers[i];
      const px = worldarraysPixels(src)!;
      const at = i * layerBytes;
      diffuse.set(px.data, at);
      px.data = diffuse.subarray(at, at + layerBytes);

      const fbTex = src._fullbright ?? null;
      const fb = worldarraysPixels(fbTex);
      if (fb !== null && fb.width === cls.w && fb.height === cls.h) {
        if (fullbright === null) fullbright = new Uint8Array(layerBytes * n);
        fullbright.set(fb.data, at);
        fb.data = fullbright.subarray(at, at + layerBytes);
      }
    }
    const name = "world_" + cls.w + "x" + cls.h + (cls.mip ? "" : "_nomip");
    cls.diffuseArray = worldarraysMake(diffuse, cls, cls.layers[0], name);
    if (fullbright !== null) {
      cls.fullbrightArray = worldarraysMake(
        fullbright,
        cls,
        cls.layers[0],
        name + "_fullbright",
      );
    }
    cls.layerMap = cls.anims.length > 0 ?
      uniformArray<"float">(new Array(cls.anims.length).fill(0), "float") :
      null;
  }
}

/**
 * Points each animated slot at the layer of the frame it shows now. frameOf
 * is the current frame texture of a slot's world material (the view's
 * material table).
 */
export function worldarraysAnimate(
  frameOf: (material: number) => QuakeTexture | null,
): void {
  for (let c = 0; c < _classes.length; c++) {
    const cls = _classes[c];
    const map = cls.layerMap;
    if (map === null) continue;
    for (let i = 0; i < cls.anims.length; i++) {
      const frame = frameOf(cls.anims[i]);
      const layer = frame != null ? cls.layerOf.get(frame) : undefined;
      if (layer !== undefined) map.array[i] = layer;
    }
  }
}

/** Frees the arrays (a map change). The source textures keep their views. */
export function worldarraysReset(): void {
  for (const cls of _classes) {
    for (const t of [cls.diffuseArray, cls.fullbrightArray]) {
      if (t === null) continue;
      glUnregisterTexture(t);
      t.dispose();
    }
  }
  _classes.length = 0;
  _open.clear();
  _refs.clear();
}

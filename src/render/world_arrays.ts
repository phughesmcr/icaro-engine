// Origin: Icaro
// Web-only (no C source): the world's textures as texture arrays, for fewer,
// larger world batches.
//
// GLQuake binds one texture per surface chain. Here every world texture of one
// size (and mipmap setting) is a layer of one DataArrayTexture, so one
// BatchedMesh can draw surfaces of many textures: a vertex attribute
// (layerPage's first value, texLayer) names the layer, and the material samples the array at it.
//
// A texture animation (+0name, +1name...) is a set of layers. A static texture
// writes its layer to the vertices; an animated one writes -1 - slot, and the
// material reads layer = layerMap[slot], which worldarraysAnimate
// rewrites when the animation advances (no material swap, no recompile).
//
// A texture an external image replaces (QuakeTexture._external) is in the
// array of the size its image will have, which the image's header gave before
// the map was built (_extSize, model_upload.ts glReadExternalSize; the client
// waits for those reads). Its layer holds the 8-bit texture, resampled to that
// size, until the image arrives (worldarraysArrive), which writes the layer
// and marks it for upload (DataArrayTexture.addLayerUpdate), a few times a
// second. One whose header couldn't be read (a .jpg or .pcx, a glow image of
// another size) stays out of the arrays, and its surfaces keep a batch of
// their own per (texture, lightmap block), which samples the texture itself.
// No array is padded: a size gets its own array.
//
// The pixels are held once: the array's buffer is the only copy, and each
// source texture's image.data becomes a view of its layer (brush entities,
// mirrors and a texture-mode change still read the source textures). An
// external image's pixels are copied in when it arrives, and its image.data
// repointed too, unless the image cache keeps it for the next map. An image
// that never decodes leaves the placeholder (and the 8-bit fullbrights) as the
// texture. An array holds at most WORLD_ARRAY_MAX_BYTES, one buffer each.

import * as THREE from "three";
import { renderGroup, uniformArray } from "three/tsl";
import { conPrintf } from "../console/print.ts";
import type { UniformArrayNode } from "three/webgpu";
import type { DecodedImage } from "../fs/image.ts";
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

/**
 * Bytes per array (the diffuse array, and the fullbright one beside it). The
 * layers of 1024x1024 images would otherwise fill one 1 GiB buffer; a size
 * past this gets another array, and a layer past it stays out of the arrays.
 */
export const WORLD_ARRAY_MAX_BYTES = 64 * 1024 * 1024;

type RgbaImage = { data: Uint8Array; width: number; height: number };

/**
 * The images the image cache holds for the next map (model_upload.ts
 * _shrunkImages). Their pixels stay their own: a view of an array would keep
 * its buffer alive after the map.
 */
export const worldarraysKept = new WeakSet<object>();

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
  /** slot -> the layer the slot's animation is on now; null until built */
  layerMap: UniformArrayNode<"float"> | null;
  diffuseArray: THREE.DataArrayTexture | null;
  fullbrightArray: THREE.DataArrayTexture | null;
  /** the arrays' pixels (the one copy), while the arrays exist */
  diffuseData: Uint8Array | null;
  fullbrightData: Uint8Array | null;
  /** the arrays have been uploaded whole: later changes are layer updates */
  uploaded: boolean;
  /** layers were written since the last worldarraysFlush */
  dirty: boolean;
}

/** A world texture in an array: the class and the value of texLayer. */
export interface WorldTextureRef {
  cls: WorldTextureClass;
  /** a layer (>= 0), or -1 - slot for an animation (see the file header) */
  code: number;
}

const _classes: WorldTextureClass[] = [];
const _open = new Map<string, WorldTextureClass>();
// by world material
const _refs = new Map<number, WorldTextureRef | null>();

// a layer changed since the last flush, in any class
let _dirty = false;
// when worldarraysFlush may next upload (performance.now)
let _flushAt = 0;
// A layer update regenerates the mipmaps of the whole array (4 to 16 ms for
// 7 to 24 MB on WebGPU), so the images that arrive in a burst share one
// upload, and only one array is uploaded in an interval
const FLUSH_INTERVAL_MS = 250;
// the class after the one flushed last
let _flushNext = 0;

/**
 * The size a frame's layer will have: its pixels' (an RGBA8 texture), or its
 * external image's, which its header gave; null when it is neither.
 */
function worldarraysLayerSize(
  t: QuakeTexture | null | undefined,
): { width: number; height: number } | null {
  if (t === null || t === undefined) return null;
  if (t._external === true) return t._extSize ?? null;
  return worldarraysPixels(t);
}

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

/**
 * Puts world material `material`, every texture of its `cycle` (handles, its
 * own first: WorldDesc materialCycle), into an array of its size and returns
 * where it is, or null when it can't be: a frame has another size or mipmap
 * setting, no RGBA8 pixels, or an external image whose size isn't known (it
 * keeps a batch of its own). `animated` is WORLD_MATERIAL_CYCLE. Call
 * worldarraysBuild once every texture is in.
 */
export function worldarraysAdd(
  material: number,
  cycle: Int32Array,
  animated: boolean,
): WorldTextureRef | null {
  const known = _refs.get(material);
  if (known !== undefined) return known;

  const g0 = rTexture(cycle[0]);
  const first = worldarraysLayerSize(g0);
  let ok = first !== null && g0 !== null;
  for (let i = 0; ok && i < cycle.length; i++) {
    const g = rTexture(cycle[i]);
    const size = worldarraysLayerSize(g);
    ok = size !== null && size.width === first!.width &&
      size.height === first!.height &&
      g!.generateMipmaps === g0!.generateMipmaps;
  }
  if (!ok) {
    _refs.set(material, null);
    return null;
  }

  const w = first!.width;
  const h = first!.height;
  const mip = g0!.generateMipmaps;
  const maxLayers = Math.min(
    WORLD_ARRAY_MAX_LAYERS,
    Math.floor(WORLD_ARRAY_MAX_BYTES / (w * h * 4)),
  );
  if (cycle.length > maxLayers) {
    _refs.set(material, null);
    return null;
  }
  const key = w + "x" + h + (mip ? "m" : "");
  let cls = _open.get(key);
  let fresh = 0;
  for (const handle of cycle) {
    if (!cls?.layerOf.has(rTexture(handle)!)) fresh++;
  }
  if (cls === undefined || cls.layers.length + fresh > maxLayers) {
    cls = {
      id: _classes.length,
      w,
      h,
      mip,
      layers: [],
      layerOf: new Map(),
      anims: [],
      layerMap: null,
      diffuseArray: null,
      fullbrightArray: null,
      diffuseData: null,
      fullbrightData: null,
      uploaded: false,
      dirty: false,
    };
    _classes.push(cls);
    _open.set(key, cls);
  }

  for (const handle of cycle) {
    const g = rTexture(handle)!;
    if (!cls.layerOf.has(g)) {
      cls.layerOf.set(g, cls.layers.length);
      cls.layers.push(g);
    }
  }

  let code: number;
  if (animated) {
    const slot = cls.anims.length;
    cls.anims.push(material);
    code = -1 - slot;
  } else {
    code = cls.layerOf.get(g0!)!;
  }
  const ref: WorldTextureRef = { cls, code };
  _refs.set(material, ref);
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
  tex.onUpdate = () => {
    cls.uploaded = true;
  };
  // a new GPU texture is filled whole: layer updates alone would leave the
  // rest of it empty
  tex.addEventListener("dispose", () => {
    cls.uploaded = false;
    tex.clearLayerUpdates();
  });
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
      const px = worldarraysPixels(src);
      const at = i * layerBytes;
      if (px !== null) {
        if (px.width === cls.w && px.height === cls.h) {
          diffuse.set(px.data, at);
          if (!worldarraysKept.has(px)) {
            px.data = diffuse.subarray(at, at + layerBytes);
          }
        } else {
          // an external image on its way: the 8-bit texture shows meanwhile
          worldarraysResample(px, diffuse, at, cls.w, cls.h);
        }
      }

      const fb = worldarraysPixels(src._fullbright ?? null);
      const fits = fb !== null && fb.width === cls.w && fb.height === cls.h;
      // an external image on its way keeps the 8-bit texture's fullbrights
      // meanwhile, and for good if the image never decodes; a glow image on
      // its way needs its layer too
      const placeholder = src._external === true && fb !== null && !fits &&
        fb.width > 1;
      if (
        fits || placeholder ||
        (src._external === true && src._extSize?.glow === true)
      ) {
        if (fullbright === null) fullbright = new Uint8Array(layerBytes * n);
        if (fits) {
          fullbright.set(fb.data, at);
          if (!worldarraysKept.has(fb)) {
            fb.data = fullbright.subarray(at, at + layerBytes);
          }
        } else if (placeholder) {
          worldarraysResample(fb, fullbright, at, cls.w, cls.h);
        }
      }
    }
    const name = "world_" + cls.w + "x" + cls.h + (cls.mip ? "" : "_nomip");
    cls.diffuseData = diffuse;
    cls.fullbrightData = fullbright;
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
      // set once a frame (worldarraysAnimate): in the render group, one buffer
      // written once a render, not one for every batch that reads it
      uniformArray<"float">(new Array(cls.anims.length).fill(0), "float")
        .setGroup(renderGroup) :
      null;
  }
}

// Nearest-neighbour resample of src into the layer of dst at byte `at`
function worldarraysResample(
  src: RgbaImage,
  dst: Uint8Array,
  at: number,
  w: number,
  h: number,
): void {
  const sw = src.width;
  const sh = src.height;
  const bytes = src.data.byteOffset % 4 === 0 ?
    src.data :
    new Uint8Array(src.data);
  const from = new Uint32Array(bytes.buffer, bytes.byteOffset, sw * sh);
  const to = new Uint32Array(dst.buffer, dst.byteOffset + at, w * h);
  const column = new Int32Array(w);
  for (let x = 0; x < w; x++) column[x] = Math.floor(x * sw / w);
  for (let y = 0; y < h; y++) {
    const row = Math.floor(y * sh / h) * sw;
    const out = y * w;
    for (let x = 0; x < w; x++) to[out + x] = from[row + column[x]];
  }
}

/**
 * An external image (and its glow image, or null for none) has arrived for
 * `texture`: writes them into its layer of the arrays, if it is in one, and
 * repoints their pixels at it. An image of another size than its header gave
 * leaves the layer as it was. Once the arrays have been uploaded the layer is
 * marked for upload (worldarraysFlush); before, the upload carries it.
 */
export function worldarraysArrive(
  texture: QuakeTexture,
  image: DecodedImage,
  glow: DecodedImage | null,
): void {
  for (let c = 0; c < _classes.length; c++) {
    const cls = _classes[c];
    const layer = cls.layerOf.get(texture);
    if (layer === undefined || cls.diffuseData === null) continue;
    const layerBytes = cls.w * cls.h * 4;
    if (
      image.width !== cls.w || image.height !== cls.h ||
      image.data.length !== layerBytes
    ) {
      conPrintf(
        "Replacement " + texture.name + " is " + image.width + "x" +
          image.height + ", not the " + cls.w + "x" + cls.h +
          " its header gave\n",
      );
      continue;
    }
    const at = layer * layerBytes;
    cls.diffuseData.set(image.data, at);
    if (!worldarraysKept.has(image)) {
      image.data = cls.diffuseData.subarray(at, at + layerBytes);
    }
    const fb = cls.fullbrightData;
    if (fb !== null) {
      if (
        glow !== null && glow.width === cls.w && glow.height === cls.h &&
        glow.data.length === layerBytes
      ) {
        fb.set(glow.data, at);
        if (!worldarraysKept.has(glow)) {
          glow.data = fb.subarray(at, at + layerBytes);
        }
      } else {
        fb.fill(0, at, at + layerBytes);
      }
    }
    if (!cls.uploaded) continue;
    cls.diffuseArray!.addLayerUpdate(layer);
    cls.fullbrightArray?.addLayerUpdate(layer);
    cls.dirty = true;
    _dirty = true;
  }
}

/**
 * Uploads the layers worldarraysArrive wrote, one array at most every
 * FLUSH_INTERVAL_MS, the next dirty one each time. Each frame's call is a
 * comparison when nothing changed.
 */
export function worldarraysFlush(): void {
  if (!_dirty) return;
  const now = performance.now();
  if (now < _flushAt) return;
  _flushAt = now + FLUSH_INTERVAL_MS;
  const n = _classes.length;
  const start = _flushNext;
  let more = false;
  let flushed = false;
  for (let i = 0; i < n; i++) {
    const cls = _classes[(start + i) % n];
    if (!cls.dirty) continue;
    if (flushed) {
      more = true;
      break;
    }
    cls.dirty = false;
    if (cls.diffuseArray !== null) cls.diffuseArray.needsUpdate = true;
    if (cls.fullbrightArray !== null) cls.fullbrightArray.needsUpdate = true;
    _flushNext = (cls.id + 1) % n;
    flushed = true;
  }
  _dirty = more;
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
  _dirty = false;
  _flushNext = 0;
}

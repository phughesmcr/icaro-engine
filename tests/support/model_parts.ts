// The parts of a loaded model a test reads. A Model of any kind has every
// field, so these check that the one asked for is there.

import type { Texture } from "three/webgpu";
import type { Model, ModelCacheData } from "../../src/sim/model/types.ts";
import type { SkelModel } from "../../src/sim/model/skeleton.ts";
import { AliasHdr } from "../../src/sim/model/types_alias.ts";
import {
  MSprite,
  MSpriteFrame,
  MSpriteGroup,
} from "../../src/sim/model/types_sprite.ts";
import { assertExists, assertInstanceOf } from "./assert.ts";

/** The tables every loaded map has */
type BrushTables = "surfaces" | "nodes" | "leafs" | "planes" | "texinfo";

export type BrushModel =
  & Model
  & { [K in BrushTables]: NonNullable<Model[K]> };

export function assertBrush(mod: Model): asserts mod is BrushModel {
  assertExists(mod.surfaces, "surfaces");
  assertExists(mod.nodes, "nodes");
  assertExists(mod.leafs, "leafs");
  assertExists(mod.planes, "planes");
  assertExists(mod.texinfo, "texinfo");
}

/** An alias model's or an IQM's header */
export function aliasOf(data: ModelCacheData): AliasHdr {
  assertInstanceOf(data, AliasHdr);
  return data;
}

/** An IQM's or an MD5 replacement's skeleton */
export function skelOf(hdr: AliasHdr): SkelModel {
  assertExists(hdr.md5, "a skeleton");
  return hdr.md5;
}

export function spriteOf(data: ModelCacheData): MSprite {
  assertInstanceOf(data, MSprite);
  return data;
}

/** Frame `i` of a sprite, which is a single one */
export function singleFrame(sprite: MSprite, i: number): MSpriteFrame {
  const { frameptr } = sprite.frames[i];
  assertInstanceOf(frameptr, MSpriteFrame);
  return frameptr;
}

/** Frame `i` of a sprite, which is a group */
export function groupFrame(sprite: MSprite, i: number): MSpriteGroup {
  const { frameptr } = sprite.frames[i];
  assertInstanceOf(frameptr, MSpriteGroup);
  return frameptr;
}

export interface Pixels {
  width: number;
  height: number;
  data: Uint8Array | Uint8ClampedArray;
}

function isPixels(image: unknown): image is Pixels {
  return typeof image === "object" && image !== null &&
    "width" in image && typeof image.width === "number" &&
    "height" in image && typeof image.height === "number" &&
    "data" in image &&
    (image.data instanceof Uint8Array ||
      image.data instanceof Uint8ClampedArray);
}

/** The image of a texture made from bytes, which three types as unknown */
export function pixelsOf(texture: Texture | null | undefined): Pixels {
  assertExists(texture, "a texture");
  const { image } = texture;
  if (!isPixels(image)) throw new Error(`${texture.name}: no bytes`);
  return image;
}

export const texelsOf = (texture: Texture | null | undefined) =>
  pixelsOf(texture).data;

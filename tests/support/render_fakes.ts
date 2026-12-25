// Hand-made parts of a scene for the render tests: real objects with the
// fields a test names set, and stand-ins for what needs a GPU.

import type { RendererLike } from "../../src/platform/vid_state.ts";
import type { QuakeTexture } from "../../src/render/definitions.ts";
import { DLight, Entity } from "../../src/sim/entity_types.ts";
import { Model } from "../../src/sim/model/types.ts";
import { AliasHdr } from "../../src/sim/model/types_alias.ts";
import * as THREE from "three/webgpu";
import { assertInstanceOf } from "./assert.ts";

export const makeEntity = (fields: Partial<Entity> = {}): Entity =>
  Object.assign(new Entity(), fields);

export const makeLight = (fields: Partial<DLight> = {}): DLight =>
  Object.assign(new DLight(), fields);

export const makeModel = (fields: Partial<Model> = {}): Model =>
  Object.assign(new Model(), fields);

export const makeAliasHdr = (fields: Partial<AliasHdr> = {}): AliasHdr =>
  Object.assign(new AliasHdr(), fields);

/** A texture with no image, or `fields`' */
export const makeQuakeTexture = (
  fields: Partial<QuakeTexture> = {},
): QuakeTexture => Object.assign(new THREE.Texture(), fields);

/**
 * A renderer with only `parts`: code that calls anything else throws, so a
 * test names everything the renderer is asked for. State a test reads back
 * goes in `parts` too.
 */
export const fakeRenderer = <T extends Partial<RendererLike>>(
  parts: T,
): RendererLike & T => parts as RendererLike & T;

/** The renderer's WebXR side, of which only `isPresenting` is read */
export const fakeXr = (xr = { isPresenting: false }): RendererLike["xr"] =>
  xr as RendererLike["xr"];

/** A drawn object that is a mesh; `Object3D` has no geometry or material */
export function meshOf(object: THREE.Object3D | null | undefined): THREE.Mesh {
  assertInstanceOf(object, THREE.Mesh);
  return object;
}

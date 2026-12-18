// Origin: Icaro
// A copy of what the view has drawn so far, for a material that bends the
// light behind it (refractive water, water.ts and materials.ts).
//
// Three.js's viewportSharedTexture() copies the colour once a render, when an
// object that uses it is drawn, so a frame with no such object pays nothing.
// But its copy is an 8-bit texture, which can't take a half-float view
// target's pixels (WebGL2's copyTexSubImage2D and WebGPU's copy both need the
// same format), and viewportTexture() makes a copy for each render target and
// keeps it for good, which a view target freed at every dynres step would leak.
// These nodes keep one texture for each kind of target instead, and the copy
// happens once for all of them: the nodes' updateReference gives every
// instance the same key, which is what Three.js's once-a-render check goes by.

import * as THREE from "three";
import { ViewportTextureNode } from "three/webgpu";
import { nodeObject, screenUV } from "three/tsl";

/**
 * A copy of one target's colour or depth. A copy is for one size of one kind of
 * target: a second size would make the texture grow and shrink every frame.
 */
interface Copy<T extends THREE.Texture> {
  texture: T;
  type: number;
  format: number;
  space: string;
  width: number;
  height: number;
  /** When it was last asked for, for dropping the oldest */
  used: number;
}

/** More than this many sizes and kinds in use at once is a resize in progress */
const MAX_COPIES = 6;

const colourCopies: Copy<THREE.FramebufferTexture>[] = [];
const depthCopies: Copy<THREE.DepthTexture>[] = [];
let tick = 0;
const _size = new THREE.Vector2();

// What the once-a-render check goes by: all of one kind are a single node
const COLOUR_KEY = { copy: "colour" };
const DEPTH_KEY = { copy: "depth" };

interface TargetLike {
  texture?: THREE.Texture;
  width?: number;
  height?: number;
  getDrawingBufferSize?(size: THREE.Vector2): THREE.Vector2;
}

/** The size ViewportTextureNode.updateBefore gives the copy */
function sizeOf(reference: TargetLike | null): void {
  if (reference === null) _size.set(1, 1);
  else if (reference.getDrawingBufferSize !== undefined) {
    reference.getDrawingBufferSize(_size);
  } else _size.set(reference.width ?? 1, reference.height ?? 1);
}

function dropOldest(copies: Copy<THREE.Texture>[]): void {
  let oldest = 0;
  for (let i = 1; i < copies.length; i++) {
    if (copies[i].used < copies[oldest].used) oldest = i;
  }
  copies[oldest].texture.dispose();
  copies.splice(oldest, 1);
}

// No allocation unless a new size or kind of target turns up
function colourFor(reference: TargetLike | null): THREE.FramebufferTexture {
  const source = reference?.texture;
  const type = source?.type ?? THREE.UnsignedByteType;
  const format = source?.format ?? THREE.RGBAFormat;
  const space = source?.colorSpace ?? THREE.NoColorSpace;
  sizeOf(reference);
  const width = _size.x;
  const height = _size.y;
  for (let i = 0; i < colourCopies.length; i++) {
    const c = colourCopies[i];
    if (
      c.type === type && c.format === format && c.space === space &&
      c.width === width && c.height === height
    ) {
      c.used = ++tick;
      return c.texture;
    }
  }
  const texture = new THREE.FramebufferTexture(1, 1);
  texture.type = type;
  texture.format = format;
  texture.colorSpace = space;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  if (colourCopies.length >= MAX_COPIES) dropOldest(colourCopies);
  colourCopies.push({
    texture,
    type,
    format,
    space,
    width,
    height,
    used: ++tick,
  });
  return texture;
}

function depthFor(reference: TargetLike | null): THREE.DepthTexture {
  sizeOf(reference);
  const width = _size.x;
  const height = _size.y;
  for (let i = 0; i < depthCopies.length; i++) {
    const c = depthCopies[i];
    if (c.width === width && c.height === height) {
      c.used = ++tick;
      return c.texture;
    }
  }
  const texture = new THREE.DepthTexture(1, 1);
  texture.minFilter = THREE.NearestFilter;
  texture.magFilter = THREE.NearestFilter;
  if (depthCopies.length >= MAX_COPIES) dropOldest(depthCopies);
  depthCopies.push({
    texture,
    type: 0,
    format: 0,
    space: "",
    width,
    height,
    used: ++tick,
  });
  return texture;
}

/**
 * Frees the copies, when no refracting liquid is in view (r_waterstyle 1, a
 * map change). The next one to be drawn makes them again.
 */
export function viewCopyRelease(): void {
  if (colourCopies.length === 0 && depthCopies.length === 0) return;
  for (const c of colourCopies) c.texture.dispose();
  for (const c of depthCopies) c.texture.dispose();
  colourCopies.length = 0;
  depthCopies.length = 0;
}

/** How many copies are held, for the tests */
export function viewCopyCount(): number {
  return colourCopies.length + depthCopies.length;
}

// What a node holds until it is first drawn, when updateReference gives it the
// copy of the target
let colourPlaceholder: THREE.FramebufferTexture | null = null;
let depthPlaceholder: THREE.DepthTexture | null = null;

function placeholder(depth: boolean): THREE.Texture {
  if (depth) return depthPlaceholder ??= new THREE.DepthTexture(1, 1);
  return colourPlaceholder ??= new THREE.FramebufferTexture(1, 1);
}

// ViewportTextureNode's types leave out what a subclass changes
// deno-lint-ignore no-explicit-any
const Base = ViewportTextureNode as any;

/** Samples the copy of the view's colour or depth, which it makes if need be */
class ViewCopyNode extends Base {
  static get type(): string {
    return "IcaroViewCopyNode";
  }

  readonly copiesDepth: boolean;

  constructor(uvNode: unknown, copiesDepth: boolean) {
    super(uvNode, null, placeholder(copiesDepth));
    this.copiesDepth = copiesDepth;
  }

  // One texture for each size and kind of target, not for each target
  getTextureForReference(reference: TargetLike | null = null) {
    if (reference === null) return placeholder(this.copiesDepth);
    return this.copiesDepth ? depthFor(reference) : colourFor(reference);
  }

  // The base class passes the node's texture as a third argument, which is
  // not what the constructor takes
  clone() {
    const copy = new ViewCopyNode(this.uvNode, this.copiesDepth);
    copy.generateMipmaps = this.generateMipmaps;
    return copy;
  }

  updateReference(frame: unknown) {
    super.updateReference(frame);
    return this.copiesDepth ? DEPTH_KEY : COLOUR_KEY;
  }
}

/**
 * The view's colour at `uv` (the screen's by default), as it is when the first
 * object that samples it is drawn. Every such object in a render shares the one
 * copy.
 */
export function viewColourCopy(uv: unknown = screenUV) {
  return nodeObject(new ViewCopyNode(uv, false));
}

/** The view's depth at `uv`, copied with the colour */
export function viewDepthCopy(uv: unknown = screenUV) {
  return nodeObject(new ViewCopyNode(uv, true));
}

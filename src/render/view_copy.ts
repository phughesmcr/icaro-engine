// Origin: Icaro
// A copy of what the view has drawn so far, for a material that bends the
// light behind it (refractive water, water.ts and materials/surfaces.ts).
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
import {
  type Node,
  type NodeBuilder,
  type NodeFrame,
  ViewportTextureNode,
} from "three/webgpu";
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
  /** Asked for since the last endFrame */
  used: boolean;
  /** Frames since it was last asked for */
  idle: number;
}

/**
 * Frames an unused copy is kept: a second at 60 a second. Water that comes and
 * goes at the edge of the PVS, or as the player turns, would otherwise free
 * and make the textures again and again.
 */
const GRACE_FRAMES = 60;

/** The size of the view's target, which a copy of another size isn't kept for */
let viewWidth = 0;
let viewHeight = 0;

const colourCopies: Copy<THREE.FramebufferTexture>[] = [];
const depthCopies: Copy<THREE.DepthTexture>[] = [];
const _size = new THREE.Vector2();

// What the once-a-render check goes by: all of one kind are a single node
const COLOUR_KEY = { copy: "colour" };
const DEPTH_KEY = { copy: "depth" };

interface TargetLike {
  texture?: Pick<THREE.Texture, "type" | "format" | "colorSpace">;
  width?: number;
  height?: number;
  stencilBuffer?: boolean;
  getDrawingBufferSize?(size: THREE.Vector2): THREE.Vector2;
}

/** The size ViewportTextureNode.updateBefore gives the copy */
function sizeOf(reference: TargetLike | null): void {
  if (reference === null) _size.set(1, 1);
  else if (reference.getDrawingBufferSize !== undefined) {
    reference.getDrawingBufferSize(_size);
  } else _size.set(reference.width ?? 1, reference.height ?? 1);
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
      c.used = true;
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
  colourCopies.push({
    texture,
    type,
    format,
    space,
    width,
    height,
    used: true,
    idle: 0,
  });
  return texture;
}

function depthFor(reference: TargetLike | null): THREE.DepthTexture {
  // a target with a stencil has a depth-stencil buffer, which a depth-only
  // copy can't take
  const stencil = reference?.stencilBuffer === true;
  const format = stencil ? THREE.DepthStencilFormat : THREE.DepthFormat;
  sizeOf(reference);
  const width = _size.x;
  const height = _size.y;
  for (let i = 0; i < depthCopies.length; i++) {
    const c = depthCopies[i];
    if (c.format === format && c.width === width && c.height === height) {
      c.used = true;
      return c.texture;
    }
  }
  const texture = new THREE.DepthTexture(1, 1);
  texture.format = format;
  texture.type = stencil ? THREE.UnsignedInt248Type : THREE.UnsignedIntType;
  texture.minFilter = THREE.NearestFilter;
  texture.magFilter = THREE.NearestFilter;
  depthCopies.push({
    texture,
    type: texture.type,
    format,
    space: "",
    width,
    height,
    used: true,
    idle: 0,
  });
  return texture;
}

function dropUnused(copies: Copy<THREE.Texture>[]): void {
  for (let i = copies.length - 1; i >= 0; i--) {
    const c = copies[i];
    if (c.used) {
      c.used = false;
      c.idle = 0;
    } else if (
      ++c.idle > GRACE_FRAMES ||
      (viewWidth > 0 && (c.width !== viewWidth || c.height !== viewHeight))
    ) {
      c.texture.dispose();
      copies.splice(i, 1);
    }
  }
}

/** The size of this frame's view target (rPostprocessBeginView) */
export function viewCopyView(width: number, height: number): void {
  viewWidth = width;
  viewHeight = height;
}

/**
 * Once a frame, after the last render: frees the copies that no draw has asked
 * for in a second, as rPostprocessEndFrame frees the view's targets, and at
 * once those no draw asked for this frame whose size isn't the view target's
 * (a dynamic resolution step, a resize). The next refracting liquid to be drawn
 * makes them again.
 */
export function viewCopyEndFrame(): void {
  dropUnused(colourCopies);
  dropUnused(depthCopies);
}

/** Frees all the copies now (a map change, r_waterstyle 1) */
export function viewCopyRelease(): void {
  for (let i = 0; i < colourCopies.length; i++) {
    colourCopies[i].texture.dispose();
  }
  for (let i = 0; i < depthCopies.length; i++) depthCopies[i].texture.dispose();
  colourCopies.length = 0;
  depthCopies.length = 0;
}

/** How many copies are held, for the tests */
export function viewCopyCount(): number {
  return colourCopies.length + depthCopies.length;
}

// What a node holds until it is first drawn, when updateReference gives it the
// copy of the target. The node graph is built once, with this texture, and the
// WebGPU shader it makes reads the texture by what its filters were then (a
// nearest one by textureLoad, with no interpolation): so it has the copy's.
let colourPlaceholder: THREE.FramebufferTexture | null = null;
let depthPlaceholder: THREE.DepthTexture | null = null;

function placeholder(depth: boolean): THREE.Texture {
  if (depth) {
    if (depthPlaceholder === null) {
      depthPlaceholder = new THREE.DepthTexture(1, 1);
      depthPlaceholder.minFilter = THREE.NearestFilter;
      depthPlaceholder.magFilter = THREE.NearestFilter;
    }
    return depthPlaceholder;
  }
  if (colourPlaceholder === null) {
    colourPlaceholder = new THREE.FramebufferTexture(1, 1);
    colourPlaceholder.minFilter = THREE.LinearFilter;
    colourPlaceholder.magFilter = THREE.LinearFilter;
    colourPlaceholder.generateMipmaps = false;
  }
  return colourPlaceholder;
}

/** Samples the copy of the view's colour or depth, which it makes if need be */
class ViewCopyNode extends ViewportTextureNode {
  static get type(): string {
    return "IcaroViewCopyNode";
  }

  readonly copiesDepth: boolean;

  constructor(uvNode: Node, copiesDepth: boolean) {
    super(uvNode, null, placeholder(copiesDepth));
    this.copiesDepth = copiesDepth;
  }

  // One texture for each size and kind of target, not for each target
  override getTextureForReference(reference: TargetLike | null = null) {
    if (reference === null) return placeholder(this.copiesDepth);
    return this.copiesDepth ? depthFor(reference) : colourFor(reference);
  }

  // The base class passes the node's texture as a third argument, which is
  // not what the constructor takes. Its type is `this`, which only a cast can
  // give a new object; nothing extends this class, so it is one
  override clone(): this {
    const copy = new ViewCopyNode(this.uvNode ?? screenUV, this.copiesDepth);
    copy.generateMipmaps = this.generateMipmaps;
    return copy as this;
  }

  override updateReference(frame: NodeBuilder | NodeFrame) {
    super.updateReference(frame);
    return this.copiesDepth ? DEPTH_KEY : COLOUR_KEY;
  }
}

/**
 * The view's colour at `uv` (the screen's by default), as it is when the first
 * object that samples it is drawn. Every such object in a render shares the one
 * copy.
 */
export function viewColourCopy(uv: Node = screenUV) {
  return nodeObject(new ViewCopyNode(uv, false));
}

/** The view's depth at `uv`, copied with the colour */
export function viewDepthCopy(uv: Node = screenUV) {
  return nodeObject(new ViewCopyNode(uv, true));
}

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

/** The colour copies: one for each type, format and colour space of target */
const colourCopies = new Map<string, THREE.FramebufferTexture>();
let depthCopy: THREE.DepthTexture | null = null;

// What the once-a-render check goes by: all of one kind are a single node
const COLOUR_KEY = { copy: "colour" };
const DEPTH_KEY = { copy: "depth" };

interface TargetLike {
  texture?: THREE.Texture;
}

function colourFor(target: TargetLike | null): THREE.FramebufferTexture {
  const source = target?.texture;
  const type = source?.type ?? THREE.UnsignedByteType;
  const format = source?.format ?? THREE.RGBAFormat;
  const space = source?.colorSpace ?? THREE.NoColorSpace;
  const key = type + ":" + format + ":" + space;
  let copy = colourCopies.get(key);
  if (copy === undefined) {
    copy = new THREE.FramebufferTexture(1, 1);
    copy.type = type;
    copy.format = format;
    copy.colorSpace = space;
    copy.minFilter = THREE.LinearFilter;
    copy.magFilter = THREE.LinearFilter;
    copy.generateMipmaps = false;
    colourCopies.set(key, copy);
  }
  return copy;
}

function depthFor(): THREE.DepthTexture {
  if (depthCopy === null) {
    depthCopy = new THREE.DepthTexture(1, 1);
    depthCopy.minFilter = THREE.NearestFilter;
    depthCopy.magFilter = THREE.NearestFilter;
  }
  return depthCopy;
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
    super(
      uvNode,
      null,
      copiesDepth ? depthFor() : colourFor(null),
    );
    this.copiesDepth = copiesDepth;
  }

  // One texture for each kind of target, not for each target
  getTextureForReference(reference: TargetLike | null = null) {
    return this.copiesDepth ? depthFor() : colourFor(reference);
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

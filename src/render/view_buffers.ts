// Origin: Icaro
// Web-only: depth and entity-label buffers of the 3D view for
// agents and programs (Phase 8 step 8.13, docs/wiki/agent.md). The Renderer
// port's readViewBuffers. Everything here runs, and is first made, only when
// asked: a frame that nobody reads pays nothing.
//
// The scene the last view left is drawn once more into a float target, each
// mesh with a stand-in material that writes (view depth, entity number). The
// stand-in keeps its source's vertex positions (alias pose lerp, underwater
// warp) and alpha test (fences, sprites), which one override material can't.

import * as THREE from "three";
import { MeshBasicNodeMaterial, RenderTarget } from "three/webgpu";
import type { Node, WebGPURenderer } from "three/webgpu";
// @ts-types="npm:@types/three@0.187.0/tsl"
import {
  attribute,
  float,
  positionView,
  texture,
  uniform,
  uv,
  vec3,
  vec4,
} from "three/tsl";
import { glBorrowMaterialState } from "./materials.ts";
import { isXRActive, vidState } from "../platform/vid_state.ts";
import { rState } from "./render_state.ts";
import { rWarmupPending } from "./warmup.ts";
import type { ViewBuffers } from "../platform/ports/scene_port.ts";
import { QUAKE_LABEL_GUN, type QuakeObject3D } from "./definitions.ts";
import { threeTables } from "./scene_tables.ts";

// The material fields the stand-in reads; node materials have the nodes
interface SourceMaterial extends THREE.Material {
  map?: THREE.Texture | null;
  positionNode?: Node | null;
  colorNode?: Node | null;
  opacityNode?: Node | null;
}

interface StandIn {
  material: MeshBasicNodeMaterial;
  positionNode: Node | null;
  colorNode: Node | null;
  opacityNode: Node | null;
}

interface Swap {
  object: THREE.Mesh;
  material: THREE.Material | THREE.Material[];
  visible: boolean;
}

let target: RenderTarget | null = null;
let outputNode: Node | null = null;
// shared by the opaque meshes with plain vertex positions, one per side
let plain: MeshBasicNodeMaterial[] | null = null;
// the rest, one per source material, dropped when its source is disposed
const standins = new WeakMap<THREE.Material, StandIn>();
const clearColor = new THREE.Color();

// R = view depth, G = the object's entity number
function rBuffersOutput(): Node {
  if (outputNode !== null) return outputNode;
  const label = uniform(0).onObjectUpdate(
    ({ object }) => (object?.userData.quakeLabel as number | undefined) ?? 0,
  );
  outputNode = vec4(positionView.z.negate(), label, 0, 1);
  return outputNode;
}

// A batch of alias entities' (alias_batch.ts): each instance's own label
let instancedOutputNode: Node | null = null;

function rBuffersInstancedOutput(): Node {
  if (instancedOutputNode !== null) return instancedOutputNode;
  const label = float(attribute("aliasLabel", "float"));
  instancedOutputNode = vec4(positionView.z.negate(), label, 0, 1);
  return instancedOutputNode;
}

function rBuffersMaterial(instanced = false): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial({ fog: false });
  material.lights = false;
  material.toneMapped = false;
  material.blending = THREE.NoBlending;
  material.outputNode = instanced ?
    rBuffersInstancedOutput() :
    rBuffersOutput();
  return material;
}

function rStandInMaterial(source: SourceMaterial): MeshBasicNodeMaterial {
  const positionNode = source.positionNode ?? null;
  const cutout = source.alphaTest > 0;
  if (positionNode === null && cutout === false) {
    plain ??= [THREE.FrontSide, THREE.BackSide, THREE.DoubleSide].map(
      (side) => {
        const material = rBuffersMaterial();
        material.side = side;
        return material;
      },
    );
    return plain[source.side];
  }

  const colorNode = cutout === true ? source.colorNode ?? null : null;
  const opacityNode = cutout === true ? source.opacityNode ?? null : null;
  let standin = standins.get(source);
  if (
    standin === undefined || standin.positionNode !== positionNode ||
    standin.colorNode !== colorNode || standin.opacityNode !== opacityNode
  ) {
    standin?.material.dispose();
    const material = rBuffersMaterial(
      (source as { instanced?: boolean }).instanced === true,
    );
    material.positionNode = positionNode;
    glBorrowMaterialState(material, source);
    if (cutout === true) {
      // the source's texel alpha, for its alpha test
      let alpha: Node<"float"> = float(1);
      if (colorNode !== null) {
        alpha = alpha.mul(vec4(colorNode as ReturnType<typeof vec4>).a);
      } else if (source.map != null) {
        alpha = alpha.mul(texture(source.map, uv()).a);
      }
      if (opacityNode !== null) {
        alpha = alpha.mul(opacityNode as ReturnType<typeof float>);
      }
      material.colorNode = vec4(vec3(0), alpha);
      material.opacityNode = float(1);
    }
    if (standin === undefined) {
      source.addEventListener("dispose", () => {
        standins.get(source)?.material.dispose();
        standins.delete(source);
      });
    }
    standin = { material, positionNode, colorNode, opacityNode };
    standins.set(source, standin);
  }

  const material = standin.material;
  // entity alpha scales the source's threshold by its opacity (entity_alpha.ts)
  const alphaTest = cutout === true && source.opacity > 0 ?
    source.alphaTest / source.opacity :
    source.alphaTest;
  if (material.alphaTest !== alphaTest || material.side !== source.side) {
    material.alphaTest = alphaTest;
    material.side = source.side;
    material.needsUpdate = true;
  }
  return material;
}

// Gives each drawable under `object` its stand-in and entity number, or hides
// it. `owner` is the label of the instance an ancestor draws (_quakeLabel).
function rSwapMaterials(
  object: THREE.Object3D,
  owner: number | null,
  swaps: Swap[],
): void {
  if (object.visible === false) return;
  const own = (object as QuakeObject3D<THREE.Object3D>)._quakeLabel ?? owner;
  const mesh = object as THREE.Mesh & { isSprite?: boolean };
  const drawable = mesh.isMesh === true || mesh.isSprite === true ||
    (object as THREE.Points).isPoints === true ||
    (object as THREE.Line).isLine === true;
  if (drawable === true) {
    const source = mesh.material;
    swaps.push({ object: mesh, material: source, visible: true });
    // Left out: particles and glows (three Sprites), the view weapon, alias
    // shadows, and what doesn't write depth but no entity owns (translucent
    // water, a sky's cloud layer)
    if (
      mesh.isMesh !== true || Array.isArray(source) === true ||
      own === QUAKE_LABEL_GUN ||
      source.userData.quakeKind === "shadow" ||
      (own === null && source.depthWrite === false)
    ) {
      mesh.visible = false;
    } else {
      mesh.userData.quakeLabel = own ?? 0;
      mesh.material = rStandInMaterial(source as SourceMaterial);
    }
  }
  for (const child of object.children) {
    rSwapMaterials(child, own, swaps);
  }
}

/**
 * Turns the target's RGBA floats (R depth, G label) into the two arrays.
 * `flip` for rows read bottom first.
 */
export function rUnpackViewBuffers(
  rgba: ArrayLike<number>,
  width: number,
  height: number,
  flip: boolean,
): ViewBuffers {
  const depth = new Float32Array(width * height);
  const labels = new Uint16Array(width * height);
  for (let y = 0; y < height; y++) {
    const row = (flip === true ? height - 1 - y : y) * width * 4;
    for (let x = 0; x < width; x++) {
      depth[y * width + x] = rgba[row + x * 4];
      labels[y * width + x] = rgba[row + x * 4 + 1];
    }
  }
  return { width, height, depth, labels };
}

/** The Renderer port's readViewBuffers. */
export function rReadViewBuffers(
  width: number,
  height: number,
): Promise<ViewBuffers> | null {
  // three's own renderer, which RendererLike only partly describes
  const renderer = vidState.renderer as WebGPURenderer | null;
  const { scene, camera } = rState;
  if (
    renderer === null || scene === null || camera === null ||
    threeTables.view.signon === false || rWarmupPending() === true ||
    isXRActive() === true
  ) {
    return null;
  }

  if (
    target === null || target.width !== width || target.height !== height
  ) {
    target?.dispose();
    target = new RenderTarget(width, height, {
      type: THREE.FloatType,
      format: THREE.RGBAFormat,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      generateMipmaps: false,
      depthBuffer: true,
      stencilBuffer: false,
    });
  }

  const swaps: Swap[] = [];
  const oldTarget = renderer.getRenderTarget();
  const oldAlpha = renderer.getClearAlpha();
  const oldBackground = scene.background;
  renderer.getClearColor(
    clearColor,
  );
  try {
    rSwapMaterials(scene, null, swaps);
    scene.background = null;
    renderer.setRenderTarget(target);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, true, false);
    renderer.render(scene, camera);
  } finally {
    for (const swap of swaps) {
      swap.object.material = swap.material;
      swap.object.visible = swap.visible;
    }
    scene.background = oldBackground;
    renderer.setRenderTarget(oldTarget);
    renderer.setClearColor(clearColor, oldAlpha);
  }

  // WebGL reads a target's rows from the bottom up, WebGPU from the top down
  const flip = (renderer.backend as { isWebGLBackend?: boolean })
    .isWebGLBackend === true;
  return renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height).then(
    (rgba) =>
      rUnpackViewBuffers(
        rgba as Float32Array, // the target is FloatType
        width,
        height,
        flip,
      ),
  );
}

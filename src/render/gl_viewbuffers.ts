// Origin: Icaro
// Web-only: depth and entity-label buffers of the 3D view for
// RL programs (Phase 8 step 8.13, docs/design/agent-interface.md). The Renderer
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
  float,
  positionView,
  texture,
  uniform,
  uv,
  vec3,
  vec4,
} from "three/tsl";
import { r_bound } from "../core/draw/r_bind.ts";
import { isXRActive, vid_state } from "../platform/vid_state.ts";
import { r_state } from "./r_state.ts";
import { R_WarmupPending } from "./gl_warmup.ts";
import type { entity_t } from "../core/common/engine_defs.ts";
import type { ViewBuffers } from "../core/draw/render_port.ts";
import type { QuakeObject3D } from "./glquake.ts";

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
let output_node: Node | null = null;
// shared by the opaque meshes with plain vertex positions, one per side
let plain: MeshBasicNodeMaterial[] | null = null;
// the rest, one per source material, dropped when its source is disposed
const standins = new WeakMap<THREE.Material, StandIn>();
const clear_color = new THREE.Color();

// R = view depth, G = the object's entity number
function R_BuffersOutput(): Node {
  if (output_node !== null) return output_node;
  const label = uniform(0).onObjectUpdate(
    ({ object }) => (object?.userData.quakeLabel as number | undefined) ?? 0,
  );
  output_node = vec4(positionView.z.negate(), label, 0, 1);
  return output_node;
}

function R_BuffersMaterial(): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial({ fog: false });
  material.lights = false;
  material.toneMapped = false;
  material.blending = THREE.NoBlending;
  material.outputNode = R_BuffersOutput();
  return material;
}

function R_StandInMaterial(source: SourceMaterial): MeshBasicNodeMaterial {
  const positionNode = source.positionNode ?? null;
  const cutout = source.alphaTest > 0;
  if (positionNode === null && cutout === false) {
    plain ??= [THREE.FrontSide, THREE.BackSide, THREE.DoubleSide].map(
      (side) => {
        const material = R_BuffersMaterial();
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
    const material = R_BuffersMaterial();
    material.positionNode = positionNode;
    if (cutout === true) {
      // the source's texel alpha, for its alpha test
      let alpha = float(1) as unknown as ReturnType<typeof vec3>["x"];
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
  // entity alpha scales the source's threshold by its opacity (gl_entalpha.ts)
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
// it. `owner` is the entity an ancestor draws for (_quakeOwner).
function R_SwapMaterials(
  object: THREE.Object3D,
  owner: entity_t | null,
  numbers: Map<entity_t, number>,
  viewent: entity_t | null,
  swaps: Swap[],
): void {
  if (object.visible === false) return;
  const own = (object as QuakeObject3D<THREE.Object3D>)._quakeOwner ?? owner;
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
      (own !== null && own === viewent) ||
      source.userData.quakeKind === "shadow" ||
      (own === null && source.depthWrite === false)
    ) {
      mesh.visible = false;
    } else {
      mesh.userData.quakeLabel = own === null ? 0 : numbers.get(own) ?? 0;
      mesh.material = R_StandInMaterial(source as SourceMaterial);
    }
  }
  for (const child of object.children) {
    R_SwapMaterials(child, own, numbers, viewent, swaps);
  }
}

/**
 * Turns the target's RGBA floats (R depth, G label) into the two arrays.
 * `flip` for rows read bottom first.
 */
export function R_UnpackViewBuffers(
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
export function R_ReadViewBuffers(
  width: number,
  height: number,
): Promise<ViewBuffers> | null {
  // three's own renderer, which RendererLike only partly describes
  const renderer = vid_state.renderer as unknown as WebGPURenderer | null;
  const { scene, camera } = r_state;
  const world = r_bound.r_world;
  if (
    renderer === null || scene === null || camera === null || world === null ||
    world.worldmodel === null || R_WarmupPending() === true ||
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

  const numbers = new Map<entity_t, number>();
  for (let i = 1; i < world.entities.length; i++) {
    numbers.set(world.entities[i], i);
  }

  const swaps: Swap[] = [];
  const old_target = renderer.getRenderTarget();
  const old_alpha = renderer.getClearAlpha();
  const old_background = scene.background;
  renderer.getClearColor(
    clear_color as unknown as Parameters<
      WebGPURenderer["getClearColor"]
    >[0],
  );
  try {
    R_SwapMaterials(
      scene,
      null,
      numbers,
      r_bound.r_frame?.viewent ?? null,
      swaps,
    );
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
    scene.background = old_background;
    renderer.setRenderTarget(old_target);
    renderer.setClearColor(clear_color, old_alpha);
  }

  // WebGL reads a target's rows from the bottom up, WebGPU from the top down
  const flip = (renderer.backend as { isWebGLBackend?: boolean })
    .isWebGLBackend === true;
  return renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height).then(
    (rgba) =>
      R_UnpackViewBuffers(
        rgba as unknown as Float32Array,
        width,
        height,
        flip,
      ),
  );
}
